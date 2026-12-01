import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode, type SetStateAction } from 'react';
import { Button, Checkbox, Dropdown, Input, Popover, Segmented, Select, Switch, Tooltip } from 'antd';
import { CheckOutlined, DownOutlined, QuestionCircleOutlined, SearchOutlined } from '@ant-design/icons';
import { dimProduct } from '../../data';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { currentPricesByGroup } from '../../dataModel/tierPrice';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftFaint, selectSoftInk } from '../../theme/tokens';
import { tierOrderOf } from '../../dataModel/aggregate';
import { bandRangeText, readTierMotion, useTierFrames, writeTierMotion } from './useTierFrames';
import BrandDot, { brandLabelOf } from '../BrandMark';
import { configTextOf, brandOfModel, ownBrand, productHasDataInCountry, searchProductTree, shortRomram } from '../ProductCascader/tree';
import { EDITABLE_BORDER, POPOVER_Z, TIP_Z, useTopEscClose, useTreeData } from './pickerBits';
import {
  anchorContextOf,
  appendBoardDraftToMains,
  boardDraftGroupsOf,
  boardPicks,
  BOARD_COL_MIN_W,
  buildBoardColumns,
  checkNearestDraft,
  comparisonConfigOf,
  initialTierDraft,
  recommendationLevelsOf,
  recommendationLevelOfModel,
  rowViewOf,
  tierSelectionsOf,
  toggleModel,
  type BoardColumn,
  type BoardConfig,
  type BoardDraft,
  type BoardModel,
  type TierDraft,
  type TierSortMode,
} from './tierBoard';
import { selKey, withGroupSelections } from '../../state/mainSelection';
import { useSlotNavigation } from './useSlotNavigation';
import SlotNavButtons from './SlotNavButtons';
import { recordMainsChange } from './mainsUndo';

const NUM: CSSProperties = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' };
const GHOST_BTN: CSSProperties = {
  height: 24,
  padding: '0 10px',
  borderRadius: radius.control,
  border: `1px solid ${color.hairline}`,
  background: color.canvas,
  font: 'inherit',
  fontSize: 12,
  color: color.body,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const chipTextOf = (romram: string): string => {
  const text = configTextOf(romram);
  return text ? shortRomram(text) : '';
};

function ConfigChip({ model, shown, currency, onChoose }: { model: BoardModel; shown: BoardConfig; currency: 'usd' | 'local'; onChoose: (config: BoardConfig) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<'bottomRight' | 'topRight'>('bottomRight');
  const chipRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useTopEscClose(open, () => setOpen(false));
  const text = chipTextOf(shown.sel.romram);
  const label = configTextOf(shown.sel.romram) || '默认配置';
  if (model.configs.length <= 1) {
    return text ? <span className="tnum" style={{ ...NUM, maxWidth: 96, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: color.body }}>{text}</span> : null;
  }
  const options = [...model.configs.filter((c) => c.usd != null), ...model.configs.filter((c) => c.usd == null)];
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={(next) => {
        if (next) {
          const chip = chipRef.current;
          const panel = chip?.closest('[data-lpl-picker-panel]');
          if (chip && panel) {
            const room = panel.getBoundingClientRect().bottom - chip.getBoundingClientRect().bottom;
            setPlacement(room < 40 + options.length * 29 ? 'topRight' : 'bottomRight');
          }
        }
        setOpen(next);
      }}
      placement={placement}
      autoAdjustOverflow
      getPopupContainer={(node) => node.closest<HTMLElement>('[data-lpl-picker-panel]') ?? document.body}
      zIndex={POPOVER_Z}
      arrow={false}
      destroyOnHidden
      afterOpenChange={(visible) => {
        if (!visible) return;
        const current = menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
          ?? menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
        current?.focus();
      }}
      styles={{ body: { padding: 4, width: 208 } }}
      content={
        <div
          ref={menuRef}
          role="listbox"
          aria-label={`${model.name} 的配置`}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
            next?.focus();
            event.preventDefault();
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 1 }}
        >
          {options.map((config) => {
            const active = config.selKey === shown.selKey;
            const configLabel = configTextOf(config.sel.romram) || '默认配置';
            return (
              <button
                key={config.selKey}
                type="button"
                role="option"
                aria-selected={active}
                disabled={config.usd == null}
                className="lpl-pk-ghost"
                data-testid="tier-board-config-option"
                onClick={() => {
                  onChoose(config);
                  setOpen(false);
                  chipRef.current?.focus();
                }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 8px',
                  border: 'none', borderRadius: radius.control, background: active ? selectSoft : 'transparent',
                  color: config.usd == null ? color.mute : active ? selectSoftInk : color.ink,
                  font: 'inherit', fontSize: 12, textAlign: 'left', cursor: config.usd == null ? 'not-allowed' : 'pointer',
                }}
              >
                <span style={{ width: 14, flexShrink: 0, color: selectAccent }}>{active ? <CheckOutlined aria-hidden /> : null}</span>
                <span className="tnum" style={{ ...NUM, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{configLabel}</span>
                <span className="tnum" style={{ ...NUM, width: 72, flexShrink: 0, textAlign: 'left', fontSize: 12 }}>{config.usd == null ? '暂无价格' : formatPrice(Math.round(currency === 'usd' ? config.usd! : config.local!), currency)}</span>
              </button>
            );
          })}
        </div>
      }
    >
      <button
        ref={chipRef}
        type="button"
        className="lpl-pk-ghost tnum"
        data-testid="tier-board-config-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`更换配置：${model.name} 当前 ${label}`}
        style={{
          ...NUM, display: 'inline-flex', alignItems: 'center', gap: 2, height: 24, maxWidth: 96,
          padding: '0 8px', borderRadius: radius.pill, border: `1px solid ${EDITABLE_BORDER}`,
          background: color.canvas, fontSize: 12, color: color.body, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
        }}
      >
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{text || '配置'}</span>
        <span aria-hidden style={{ fontSize: 8, color: color.mute, flexShrink: 0 }}>▾</span>
      </button>
    </Popover>
  );
}

function tierDraftFromSelections(columns: readonly BoardColumn[], selections: ProductSelection[]): TierDraft {
  const owner = new Map<string, BoardModel>();
  for (const column of columns) {
    for (const section of column.sections) {
      for (const model of section.models) {
        for (const config of model.configs) owner.set(config.selKey, model);
      }
    }
  }
  const anchor = selections.find((sel) => owner.has(selKey(sel)));
  const chosen = new Map<string, string>();
  const checked = new Set<string>();
  for (const sel of selections) {
    const model = owner.get(selKey(sel));
    if (!model) continue;
    chosen.set(model.modelId, selKey(sel));
    if (anchor && model.modelId !== anchor.modelId) checked.add(model.modelId);
  }
  return { anchorKey: anchor ? selKey(anchor) : null, chosen, checked };
}

interface TierBoardPickerProps {
  onApplied: () => void;
  groupId?: string | null;
  mode?: 'append' | 'create';
  toolbarLeading?: ReactNode;
  syncAppendDraft?: { token: number; selections: ProductSelection[] };
  onAppendSelectionsChange?: (selections: ProductSelection[]) => void;
  sharedCreateDraft?: BoardDraft;
  onSharedCreateDraftChange?: (draft: BoardDraft) => void;
  createApplyRef?: MutableRefObject<(() => void) | null>;
  onCreatePreviewChange?: (groups: Array<{ main: ProductSelection; compares: ProductSelection[] }>) => void;
  /** 来源说明（C2）：紧贴在「筛选方式」工具行下方的一行 */
  sourceNote?: ReactNode;
}

export default function TierBoardPicker({ onApplied, groupId, mode = 'append', toolbarLeading, syncAppendDraft, onAppendSelectionsChange, sharedCreateDraft, onSharedCreateDraftChange, createApplyRef, onCreatePreviewChange, sourceNote }: TierBoardPickerProps) {
  const { state, actions } = useFilters();
  const { fullTree } = useTreeData();
  const industry = state.industry;
  const countryCode = state.countryCode;
  const currentGroup = groupId ? state.mains.find((card) => card.id === groupId) ?? null : state.mains[0] ?? null;
  const byGroup = useMemo(() => currentPricesByGroup(industry, countryCode), [industry, countryCode]);
  const dataKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const product of dimProduct) {
      if (product.industry !== industry) continue;
      if (productHasDataInCountry(product, countryCode)) {
        keys.add(selKey({ modelId: product.model_id, romram: product.romram, skuIds: [] }));
      }
    }
    return keys;
  }, [industry, countryCode]);
  const brandOrder = useMemo(() => fullTree.map((brand) => brand.key), [fullTree]);
  const [anchorBrand, setAnchorBrand] = useState(() => currentGroup?.main ? brandOfModel(currentGroup.main.modelId) : ownBrand());
  const baseColumns = useMemo(
    () => buildBoardColumns(byGroup, dataKeys, brandOrder, ownBrand(), industry),
    [byGroup, dataKeys, brandOrder, industry],
  );
  const [appendDraft, setAppendDraft] = useState<TierDraft>(() => initialTierDraft(baseColumns, currentGroup ? [currentGroup] : []));
  const [createDraftState, setCreateDraftState] = useState<BoardDraft>({ checked: new Set(), chosen: new Map() });
  const createDraft = sharedCreateDraft ?? createDraftState;
  const setCreateDraft = (next: SetStateAction<BoardDraft>): void => {
    const resolved = typeof next === 'function' ? next(createDraft) : next;
    if (onSharedCreateDraftChange) onSharedCreateDraftChange(resolved);
    else setCreateDraftState(resolved);
  };
  const [sortMode, setSortMode] = useState<TierSortMode>('price');
  const [search, setSearch] = useState('');
  const [motionOn, setMotionOn] = useState<boolean>(readTierMotion);
  const taskRef = useRef<{ mode: 'append' | 'create'; groupId?: string | null } | null>(null);
  useEffect(() => {
    const previous = taskRef.current;
    if (previous && (previous.mode !== mode || previous.groupId !== groupId)) {
      setAppendDraft(initialTierDraft(baseColumns, currentGroup ? [currentGroup] : []));
      setCreateDraft({ checked: new Set(), chosen: new Map() });
      setAnchorBrand(currentGroup?.main ? brandOfModel(currentGroup.main.modelId) : ownBrand());
    }
    taskRef.current = { mode, groupId };
    // 仅真实切换任务或当前组时重建；同组关闭再打开保留草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, groupId]);

  const sortDraft = useMemo<TierDraft>(() => mode === 'create'
    ? { anchorKey: null, chosen: createDraft.chosen, checked: createDraft.checked }
    : appendDraft, [mode, createDraft, appendDraft]);
  const columns = useMemo(
    () => buildBoardColumns(byGroup, dataKeys, brandOrder, anchorBrand, industry, { draft: sortDraft, sortMode }),
    [byGroup, dataKeys, brandOrder, industry, sortDraft, sortMode, mode, anchorBrand],
  );
  const brandOptions = useMemo(
    () => brandOrder.filter((brand) => columns.some((column) => column.brand === brand)).map((brand) => ({ value: brand, label: brandLabelOf(brand) })),
    [brandOrder, columns],
  );
  const picked = useMemo(() => tierSelectionsOf(columns, appendDraft), [columns, appendDraft]);
  useEffect(() => {
    if (mode !== 'append' || !syncAppendDraft || syncAppendDraft.token === 0) return;
    setAppendDraft(tierDraftFromSelections(columns, syncAppendDraft.selections));
    const anchor = syncAppendDraft.selections[0];
    if (anchor) setAnchorBrand(brandOfModel(anchor.modelId));
    // token 表示一次明确的模式接管；列重算本身不再次覆盖草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, syncAppendDraft?.token]);
  useEffect(() => {
    if (mode !== 'append' || !picked || !onAppendSelectionsChange) return;
    const known = new Set(columns.flatMap((column) => column.sections).flatMap((section) => section.models).flatMap((model) => model.configs.map((config) => config.selKey)));
    const source = syncAppendDraft?.selections ?? [currentGroup?.main, ...currentGroup?.compares ?? []].filter((sel): sel is ProductSelection => sel != null);
    const offBoard = source.filter((sel) => !known.has(selKey(sel)));
    onAppendSelectionsChange([picked.anchor.sel, ...picked.compares.map((config) => config.sel), ...offBoard]);
  }, [mode, picked, onAppendSelectionsChange, columns, syncAppendDraft, currentGroup]);
  const appendLevels = useMemo(() => recommendationLevelsOf(columns, appendDraft, industry), [columns, appendDraft, industry]);
  const createPicks = useMemo(
    () => boardPicks(columns, createDraft, anchorContextOf(columns, createDraft, industry)),
    [columns, createDraft, industry],
  );
  const createLevels = useMemo(
    () => recommendationLevelsOf(columns, createDraft, industry),
    [columns, createDraft, industry],
  );
  const searchedColumns = useMemo(() => {
    const query = search.trim();
    if (!query) return columns;
    const filteredTree = searchProductTree(fullTree, query);
    const allowed = new Map<string, Set<string>>();
    for (const brand of filteredTree) {
      for (const series of brand.series) {
        for (const model of series.models) {
          allowed.set(model.modelId, new Set(model.romrams.map((row) => selKey({ modelId: row.modelId, romram: row.romram, skuIds: [] }))));
        }
      }
    }
    const checked = mode === 'create' ? createDraft.checked : appendDraft.checked;
    return columns.map((column) => {
      const sections = column.sections.map((section) => ({
        ...section,
        models: section.models.map((model) => {
          const selected = checked.has(model.modelId)
            || (mode === 'append' && appendDraft.anchorKey != null && model.configs.some((config) => config.selKey === appendDraft.anchorKey));
          if (selected) return model;
          const configs = model.configs.filter((config) => allowed.get(model.modelId)?.has(config.selKey));
          return configs.length ? { ...model, configs } : null;
        }).filter((model): model is BoardModel => model != null),
      })).filter((section) => section.models.length > 0);
      return { ...column, sections, count: sections.reduce((total, section) => total + section.models.length, 0) };
    }).filter((column) => column.anchor || column.sections.length > 0);
  }, [columns, search, fullTree, mode, createDraft, appendDraft]);
  // C2（2026-12-01）：按档位面板列出该产业全部档位、全部品牌——不再只列主品 ±1 档的推荐候选；
  // 推荐级别仍算（行上 data-recommendation、「选最近 2 个品牌」照用），「为什么推荐」由演示框说明
  const visibleColumns = useMemo(() => {
    const anchor = searchedColumns.find((column) => column.anchor);
    if (!anchor) return [...searchedColumns];
    return [anchor, ...searchedColumns.filter((column) => !column.anchor)];
  }, [searchedColumns]);
  /** 档位行（高 → 低）：产业阶梯全部档位 + 阶梯外的档 + 暂无现价（有才列） */
  const bandRows = useMemo<(string | null)[]>(() => {
    const ladder = [...tierOrderOf(industry)].reverse();
    const seen = new Set<string>();
    let noPrice = false;
    for (const column of visibleColumns) {
      for (const section of column.sections) {
        if (section.band == null) noPrice = true;
        else seen.add(section.band);
      }
    }
    const extra = [...seen].filter((band) => !ladder.includes(band)).sort();
    return [...ladder, ...extra, ...(noPrice ? [null] : [])];
  }, [industry, visibleColumns]);
  const navigation = useSlotNavigation(visibleColumns.length, undefined, { sync: false, minSlideWidth: BOARD_COL_MIN_W });
  useLayoutEffect(() => {
    if (navigation.trackRef.current) navigation.trackRef.current.scrollLeft = 0;
  }, [anchorBrand, navigation.trackRef]);
  const columnCount = Math.min(navigation.capacity, Math.max(1, visibleColumns.length));
  // C3 演示框：驱动主品 = 悬停 / 焦点中的主品，否则当前主关注品（新建 = 已勾的那款）
  const createBaseKey = useMemo(() => {
    if (mode !== 'create') return null;
    const anchorCol = visibleColumns.find((column) => column.anchor);
    const model = anchorCol?.sections.flatMap((section) => section.models).find((item) => createDraft.checked.has(item.modelId));
    return model ? rowViewOf(model, createDraft.chosen.get(model.modelId), null, true).config.selKey : null;
  }, [mode, visibleColumns, createDraft]);
  const frames = useTierFrames({
    trackRef: navigation.trackRef,
    baseKey: mode === 'create' ? createBaseKey : appendDraft.anchorKey,
    industry,
    layoutKey: [visibleColumns, sortMode, search, appendDraft, createDraft, columnCount, bandRows],
    motionOn,
  });
  const existingMainKeys = useMemo(() => new Set(state.mains.flatMap((card) => card.main ? [selKey(card.main)] : [])), [state.mains]);
  const preview = useMemo(
    () => mode === 'create' ? boardDraftGroupsOf(columns, createDraft, industry, state.mains) : [],
    [mode, columns, createDraft, industry, state.mains],
  );
  useEffect(() => {
    if (mode === 'create') onCreatePreviewChange?.(preview);
  }, [mode, preview, onCreatePreviewChange]);
  const createAnchorContext = useMemo(() => ({
    bands: new Set(createPicks.anchors.flatMap((anchor) => anchor.band ? [anchor.band] : [])),
    prices: createPicks.anchors.flatMap((anchor) => anchor.usd != null ? [anchor.usd] : []),
    industry,
  }), [createPicks.anchors, industry]);

  const apply = (): void => {
    const previous = state.mains;
    if (mode === 'create') {
      if (!preview.length) return;
      recordMainsChange('已添加 1 个产品组', previous);
      actions.setMains(appendBoardDraftToMains(previous, columns, createDraft, industry));
      onApplied();
      return;
    }
    if (!picked || !currentGroup) return;
    const existingSelections = new Map([currentGroup.main, ...currentGroup.compares]
      .filter((sel): sel is ProductSelection => sel != null)
      .map((sel) => [selKey(sel), sel] as const));
    const selections = [picked.anchor.sel, ...picked.compares.map((config) => config.sel)].map((sel) => {
      const existing = existingSelections.get(selKey(sel));
      return existing ? { ...sel, skuIds: existing.skuIds } : sel;
    });
    const known = new Set(columns.flatMap((column) => column.sections).flatMap((section) => section.models).flatMap((model) => model.configs.map((config) => config.selKey)));
    const offBoardSource = syncAppendDraft?.selections ?? [currentGroup.main, ...currentGroup.compares].filter((sel): sel is ProductSelection => sel != null);
    const offBoard = offBoardSource.filter((sel) => !known.has(selKey(sel)));
    const finalSelections = [...new Map([...selections, ...offBoard].map((sel) => [selKey(sel), sel] as const)).values()];
    recordMainsChange('已更新产品组', previous);
    actions.setMains(previous.map((item) => item.id === currentGroup.id
      ? withGroupSelections({ ...item, main: null }, finalSelections, countryCode)
      : item));
    onApplied();
  };

  useLayoutEffect(() => {
    if (mode !== 'create' || !createApplyRef) return;
    createApplyRef.current = apply;
    return () => { createApplyRef.current = null; };
  }, [mode, createApplyRef, apply]);

  const canQuickSelect = mode === 'create'
    ? createPicks.anchors.some((anchor) => anchor.usd != null)
    : picked?.anchor.usd != null;
  const quickSelect = (brandLimit = 2): void => {
    if (!canQuickSelect) return;
    if (mode === 'create') setCreateDraft((current) => checkNearestDraft(columns, current, industry, brandLimit));
    else setAppendDraft((current) => checkNearestDraft(columns, current, industry, brandLimit));
  };

  const renderRow = (col: BoardColumn, model: BoardModel): ReactNode => {
    const shown = mode === 'create'
      ? rowViewOf(model, createDraft.chosen.get(model.modelId), createAnchorContext, col.anchor).config
      : comparisonConfigOf(model, appendDraft, picked?.anchor.usd ?? null);
    const draft = mode === 'create' ? createDraft : appendDraft;
    const currentAnchor = mode === 'append' && col.anchor && appendDraft.anchorKey === shown.selKey;
    const on = currentAnchor || draft.checked.has(model.modelId);
    const fullName = `${model.name} ${configTextOf(shown.sel.romram)}`.trim();
    const taken = mode === 'create' && col.anchor && existingMainKeys.has(shown.selKey);
    return (
      <div
        key={model.modelId}
        data-testid="tier-board-row"
        data-model={model.modelId}
        data-band={shown.band ?? ''}
        data-config={shown.selKey}
        data-recommendation={col.anchor ? '' : recommendationLevelOfModel(model, mode === 'create' ? createLevels : appendLevels) ?? ''}
        data-usd={shown.usd ?? ''}
        onMouseEnter={col.anchor ? () => frames.preview(shown.selKey) : undefined}
        onFocusCapture={col.anchor ? () => frames.preview(shown.selKey) : undefined}
        style={{
          position: 'relative', display: 'flex', alignItems: 'center', gap: 6, minHeight: 28,
          padding: '1px 6px', borderRadius: radius.control, minWidth: 0,
          // 已勾选：白底 + 细蓝描边（档位高亮占用 select-soft 底，勾选态不再靠同色底区分）
          background: on ? color.canvas : 'transparent',
          boxShadow: on ? `inset 0 0 0 1px ${selectAccent}` : undefined,
        }}
      >
        <Checkbox
          checked={on}
          disabled={taken}
          onChange={() => {
            if (mode === 'create') {
              setCreateDraft((current) => {
                if (!col.anchor) return toggleModel(current, model, !on, shown);
                const checked = new Set(current.checked);
                if (on) checked.delete(model.modelId);
                else {
                  for (const section of col.sections) {
                    for (const candidate of section.models) checked.delete(candidate.modelId);
                  }
                  checked.add(model.modelId);
                }
                return { ...current, checked, chosen: new Map(current.chosen).set(model.modelId, shown.selKey) };
              });
              return;
            }
            if (col.anchor) {
              if (currentAnchor) return;
              if (on) {
                setAppendDraft((current) => ({ ...current, ...toggleModel(current, model, false, shown) }));
                return;
              }
              setAppendDraft((current) => {
                const checked = new Set(current.checked);
                const chosen = new Map(current.chosen);
                const previous = current.anchorKey
                  ? columns.flatMap((column) => column.sections).flatMap((section) => section.models).find((item) => item.configs.some((config) => config.selKey === current.anchorKey))
                  : undefined;
                if (previous && previous.modelId !== model.modelId) {
                  checked.add(previous.modelId);
                  if (current.anchorKey) chosen.set(previous.modelId, current.anchorKey);
                }
                chosen.set(model.modelId, shown.selKey);
                return { anchorKey: shown.selKey, checked, chosen };
              });
              return;
            }
            setAppendDraft((current) => ({ ...current, ...toggleModel(current, model, !on, shown) }));
          }}
          aria-label={taken
            ? `已在产品组：${fullName}`
            : col.anchor && mode === 'append'
              ? `${currentAnchor ? '当前主关注品' : on ? '取消选择' : '设为主关注品'}：${fullName}`
              : `${on ? '取消选择' : col.anchor ? '加入新组' : '加入本组'}：${fullName}`}
        />
        <span
          data-testid="tier-board-price"
          className="tnum"
          style={{ ...NUM, width: 64, flexShrink: 0, textAlign: 'left', fontSize: 12, color: shown.usd == null ? color.mute : color.body, whiteSpace: 'nowrap' }}
        >
          {shown.usd == null ? '暂无价格' : formatPrice(Math.round(state.currency === 'usd' ? shown.usd : shown.local!), state.currency)}
        </span>
        <span
          title={model.name}
          style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: shown.usd == null ? color.mute : color.ink }}
        >
          {model.name}
        </span>
        <ConfigChip
          model={model}
          shown={shown}
          currency={state.currency}
          onChoose={(config) => {
            const update = (current: BoardDraft): BoardDraft => ({ ...current, chosen: new Map(current.chosen).set(model.modelId, config.selKey) });
            if (mode === 'create') setCreateDraft(update);
            else setAppendDraft((current) => ({ ...current, chosen: new Map(current.chosen).set(model.modelId, config.selKey) }));
          }}
        />
      </div>
    );
  };

  /** 主列键盘：↑↓ 在主关注品之间移动焦点（焦点即预览两个框） */
  const onAnchorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const boxes = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>('[data-testid="tier-board-row"] input[type="checkbox"]'));
    if (!boxes.length) return;
    const i = boxes.indexOf(document.activeElement as HTMLInputElement);
    const next = boxes[Math.max(0, Math.min(boxes.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1)))];
    next?.focus();
    event.preventDefault();
  };

  const FRAME: CSSProperties = {
    position: 'absolute', left: 0, top: 0, width: 0, height: 0, opacity: 0, pointerEvents: 'none',
    border: `1.5px solid ${selectAccent}`, background: selectSoftFaint, borderRadius: radius.control, boxSizing: 'border-box',
    // 框叠在行之上：multiply 让极淡填充只给白底着色、不冲淡文字与勾选框
    mixBlendMode: 'multiply',
  };
  const TAG: CSSProperties = {
    position: 'absolute', top: -9, height: 16, padding: '0 5px', borderRadius: radius.pill, border: `1px solid ${selectAccent}`,
    background: color.canvas, color: selectSoftInk, fontSize: 10, lineHeight: '14px', whiteSpace: 'nowrap', ...NUM,
  };

  return (
    <div data-testid="tier-board" style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, height: '100%' }}>
      <div data-testid="selector-toolbar" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8, flexShrink: 0 }}>
        {toolbarLeading}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>排序方式</span>
          <Segmented
            size="small"
            aria-label="排序方式"
            value={sortMode}
            onChange={(value) => setSortMode(value as TierSortMode)}
            options={[{ label: '价格', value: 'price' }, { label: '名称', value: 'name' }]}
          />
        </span>
        <Input
          allowClear
          size="small"
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索品牌 / 系列 / 型号 / 容量"
          aria-label="搜索品牌、系列、型号或容量"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          style={{ flex: '1 1 180px', minWidth: 160, maxWidth: 360 }}
        />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0, marginLeft: 'auto' }}>
          <SlotNavButtons navigation={navigation} />
          <Tooltip zIndex={TIP_Z} title="推荐按当前有效价格计算，只显示价格最近、同档和相邻档候选；勾选后仍需应用才会写入产品组。">
            <button type="button" aria-label="档位推荐规则说明" style={{ padding: 0, border: 'none', background: 'none', color: color.mute, cursor: 'help' }}>
              <QuestionCircleOutlined style={{ fontSize: 12 }} />
            </button>
          </Tooltip>
        </span>
      </div>
      {sourceNote}
      <div
        ref={navigation.setTrackRef}
        onScroll={navigation.onScroll}
        className="lpl-card-scroll lpl-tier-board-track"
        role="region"
        aria-label="推荐品牌列表，可使用左右方向键"
        tabIndex={0}
        style={{
          // C2：档位行跨品牌列对齐（列 = subgrid），同档位框因此是一个矩形
          position: 'relative', display: 'grid', gridAutoFlow: 'column',
          gridTemplateRows: `auto repeat(${bandRows.length}, auto)`,
          gridAutoColumns: `max(${BOARD_COL_MIN_W}px, calc((100% - ${(columnCount - 1) * 10}px) / ${columnCount}))`,
          columnGap: 10, rowGap: 0, flex: '1 1 0px', width: '100%', maxWidth: 'none', minHeight: 0, overflowX: 'auto', overflowY: 'auto', maxHeight: 'none',
          padding: '10px 0 0', alignContent: 'start', scrollSnapType: 'x mandatory', overscrollBehaviorX: 'contain', overscrollBehaviorY: 'contain', scrollbarGutter: 'stable', boxSizing: 'border-box',
        }}
      >
        {visibleColumns.length === 0 && <div role="status" style={{ padding: '24px 12px', fontSize: 12, color: color.mute }}>{mode === 'create' ? '先选择主关注品，再匹配其他品牌' : '当前没有匹配候选，可切到按产品多选'}</div>}
        {visibleColumns.map((col) => {
          const byBand = new Map(col.sections.map((section) => [section.band, section.models] as const));
          return (
          <div
            key={col.brand}
            data-testid="tier-board-column"
            data-brand={col.brand}
            data-anchor={col.anchor ? 'true' : 'false'}
            onMouseLeave={col.anchor ? () => frames.preview(null) : undefined}
            onBlurCapture={col.anchor ? (event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) frames.preview(null); } : undefined}
            onKeyDown={col.anchor ? onAnchorKeyDown : undefined}
            style={{
              gridRow: `1 / span ${bandRows.length + 1}`, display: 'grid', gridTemplateRows: 'subgrid', minWidth: BOARD_COL_MIN_W,
              border: `1px solid ${col.anchor ? selectAccent : color.hairline}`, borderRadius: radius.card,
              background: color.canvas, overflow: 'hidden', scrollSnapAlign: 'start', alignContent: 'start',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderBottom: `1px solid ${color.hairline}`, background: col.anchor ? selectSoft : color.canvas, position: 'sticky', top: 0, zIndex: 4 }}>
              <BrandDot brand={col.brand} />
              {col.anchor ? (
                <Select
                  size="small"
                  aria-label="主关注品品牌"
                  value={col.brand}
                  onChange={(value) => {
                    setAnchorBrand(value);
                    if (mode === 'create') setCreateDraft({ checked: new Set(), chosen: new Map() });
                    else setAppendDraft((current) => {
                      const checked = new Set(current.checked);
                      const chosen = new Map(current.chosen);
                      const previousKey = current.anchorKey ?? (currentGroup?.main ? selKey(currentGroup.main) : null);
                      const previous = previousKey
                        ? columns.flatMap((column) => column.sections).flatMap((section) => section.models).find((item) => item.configs.some((config) => config.selKey === previousKey))
                        : undefined;
                      if (previous && previousKey) {
                        checked.add(previous.modelId);
                        chosen.set(previous.modelId, previousKey);
                      }
                      return { ...current, anchorKey: null, checked, chosen };
                    });
                  }}
                  options={brandOptions}
                  popupMatchSelectWidth={false}
                  getPopupContainer={(node: HTMLElement) => node.closest<HTMLElement>('[data-lpl-picker-panel]') ?? document.body}
                  style={{ minWidth: 108, flexShrink: 0 }}
                  variant="borderless"
                />
              ) : (
                <span style={{ fontSize: 12, fontWeight: 600, color: color.ink }}>{brandLabelOf(col.brand)}</span>
              )}
              {col.anchor && <span style={{ marginLeft: 'auto', fontSize: 11, color: color.body }}>{mode === 'create' ? '主关注品 · 单选' : '主关注品'}</span>}
            </div>
            {bandRows.map((band) => {
              const models = byBand.get(band) ?? [];
              return (
                <div key={band ?? 'none'} data-tier-section={band ?? ''} className="lpl-tier-section" style={{ padding: '0 4px 4px', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: 14 }}>
                    <div data-testid="tier-board-band" aria-hidden style={{ flex: 1, margin: '0 4px', borderTop: `1px solid ${color.hairline}` }} />
                    {col.anchor && (
                      <span data-testid="tier-band-label" className="tnum" style={{ ...NUM, fontSize: 10, color: color.mute, paddingRight: 4, whiteSpace: 'nowrap' }}>
                        {band == null ? '暂无现价' : bandRangeText(industry, band)}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'grid', gap: 1 }}>
                    {models.map((model) => renderRow(col, model))}
                  </div>
                </div>
              );
            })}
          </div>
          );
        })}
        <div ref={frames.sameRef} aria-hidden data-testid="tier-frame-same" style={{ ...FRAME, zIndex: 2 }}>
          <span style={{ ...TAG, left: 6, mixBlendMode: 'normal' }}>{frames.labels.same}</span>
        </div>
        <div ref={frames.nearRef} aria-hidden data-testid="tier-frame-nearest" style={{ ...FRAME, zIndex: 3 }}>
          <span style={{ ...TAG, right: 6, mixBlendMode: 'normal' }}>{frames.labels.nearest}</span>
        </div>
      </div>
      <span role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
        {[frames.labels.nearest, frames.labels.same].filter(Boolean).join('；')}
      </span>
      <div data-testid="tier-board-footer" style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8, paddingTop: 8, borderTop: `1px solid ${color.hairline}`, background: color.canvas, flexWrap: 'wrap', flexShrink: 0 }}>
        <span style={{ minWidth: 0, fontSize: 12, color: color.body }}>
          {mode === 'create' ? preview.length ? '已选 1 款主关注品，竞品将归入本组' : '尚未选择主关注品' : `已选 ${picked ? 1 + picked.compares.length : 0} 款；应用后更新当前产品组`}
        </span>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: color.mute, cursor: 'pointer' }} title="主品切换时「价格最近 / 同档位」两个框平滑移动；系统开启「减少动态效果」时始终即时到位">
          <Switch size="small" checked={motionOn} aria-label="动效" onChange={(on) => { setMotionOn(on); writeTierMotion(on); }} />
          动效
        </label>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 0 }}>
          <button
            type="button"
            disabled={!canQuickSelect}
            onClick={() => quickSelect(2)}
            style={{ ...GHOST_BTN, height: 30, padding: '0 12px', borderRadius: `${radius.control}px 0 0 ${radius.control}px`, background: selectSoft, border: `1px solid ${canQuickSelect ? selectAccent : color.hairline}`, color: canQuickSelect ? selectSoftInk : color.mute, fontWeight: 600, cursor: canQuickSelect ? 'pointer' : 'not-allowed' }}
          >
            选最近 2 个品牌
          </button>
          <Dropdown
            disabled={!canQuickSelect}
            trigger={['click']}
            overlayStyle={{ zIndex: POPOVER_Z }}
            menu={{ items: [{ key: 'all', label: '全部品牌各选 1 款' }], onClick: () => quickSelect(Number.POSITIVE_INFINITY) }}
          >
            <button
              type="button"
              aria-label="更多价格相近选择"
              disabled={!canQuickSelect}
              style={{ ...GHOST_BTN, height: 30, width: 30, padding: 0, borderRadius: `0 ${radius.control}px ${radius.control}px 0`, border: `1px solid ${canQuickSelect ? selectAccent : color.hairline}`, borderLeft: 0, background: selectSoft, color: canQuickSelect ? selectSoftInk : color.mute, cursor: canQuickSelect ? 'pointer' : 'not-allowed' }}
            >
              <DownOutlined style={{ fontSize: 10 }} />
            </button>
          </Dropdown>
        </span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="lpl-pk-ghost"
            aria-label="清空当前推荐草稿"
            onClick={() => {
              if (mode === 'create') setCreateDraft({ checked: new Set(), chosen: new Map() });
              else setAppendDraft(initialTierDraft(columns, currentGroup ? [{ ...currentGroup, compares: [] }] : []));
            }}
            style={{ ...GHOST_BTN, height: 30 }}
          >
            清空
          </button>
          {mode === 'create' ? (
            <Button type="primary" size="small" disabled={!preview.length} onClick={apply}>确认添加 1 个产品组</Button>
          ) : (
            <Button type="primary" size="small" disabled={!picked} onClick={apply}>应用产品组</Button>
          )}
        </span>
      </div>
    </div>
  );
}
