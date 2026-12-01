import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ConfigProvider, Dropdown, Input, message, Modal, Popconfirm, Popover, Segmented, Select, Tooltip } from 'antd';
import {
  CheckOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  MoreOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { useFilters } from '../../state/FiltersContext';
import { useNarrowViewport } from '../../state/useNarrowViewport';
import { filterBarTheme } from '../FilterBar';
import { INDUSTRY_LABELS, INDUSTRY_ORDER, industriesOfCountry } from '../../dataModel/scope';
import { currentPricesByGroup } from '../../dataModel/tierPrice';
import { TIER_LABELS } from '../../dataModel/aggregate';
import { tierLabelShort } from '../../chart/PriceTrend/helpers';
import type { Industry } from '../../dataModel/types';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import BrandDot, { brandLabelOf } from '../BrandMark';
import {
  brandOfModel,
  defaultColorSkuIds,
  defaultConfigOfModel,
  filterProductTreeByTier,
  modelNameOf,
  referencePriceOf,
  searchProductTree,
  sortModelNodes,
  tiersOfScope,
  configTextOf,
  type BrandNode,
  type ModelNode,
  type ModelSortMode,
  type RomramNode,
} from '../ProductCascader/tree';
import { CascadePanel, type CascadeColumnSpec, type CascadeRowItem } from '../ProductCascader';
import {
  AddPill,
  ColorChip,
  DeleteX,
  EDITABLE_BORDER,
  GroupDeleteX,
  innerLayerOpen,
  PAIR_LIST_MAX_H,
  POPOVER_H,
  POPOVER_Z,
  PANEL_Z,
  RomramChip,
  RowText,
  TIP_Z,
  cascadePlacementOf,
  clampPanelPos,
  captureFocusRestore,
  panelPlacementOf,
  useTopEscClose,
  useTreeData,
  cascadeFrameOf,
  nearestSameTierModelId,
  PICKER_EDGE,
} from './pickerBits';
import { PANEL_EXIT_MS, prefersReducedMotion } from '../../theme/motion';
import {
  TEMPLATE_CAP,
  comboSignature,
  defaultTemplateName,
  planAppend,
  readCombosOf,
  writeCombosOf,
  type StoredCombo,
} from './combos';
import TemplateEditorFlyout from './TemplateEditorFlyout';
import TierBoardPicker from './TierBoardPicker';
import type { BoardDraft } from './tierBoard';
import GroupSlotStrip from './GroupSlotStrip';
import { useSlotUi } from './slotUi';
import { MainsUndoBar, recordMainsChange } from './mainsUndo';
import { GroupSourceTag } from './groupSource';
import { benchmarkSkuIdsFor } from '../../state/benchmark';
import { InfoCircleOutlined } from '@ant-design/icons';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import {
  EMPTY_MAIN_LABEL,
  isHuaweiModel,
  newCardId,
  remapSelection,
  selKey,
  selectionValidFor,
  withAutoOn,
  withGroupSelections,
} from '../../state/mainSelection';

const norm = (s: string): string => s.replace(/\s+/g, '');
const nodeSelKey = (r: RomramNode): string => `${r.modelId}|${norm(r.romram)}`;
const selectionPriceText = (node: RomramNode | null | undefined, currency: 'usd' | 'local'): string => {
  const value = referencePriceOf(node ?? undefined, currency);
  return value == null ? '暂无价格' : formatPrice(Math.round(value), currency);
};

// 级联浮层每实例类序号（2026-11-16 审视修复）：.lpl-cascade-popover 被多处弹层
// 共用，视口钳回不能靠 document.querySelector 取文档序第一个——两个本类浮层
// 并存（关闭动画期/嵌套浮窗）时会钳到别的浮层。每实例派发独立类精确定位。
let cascadePopSeq = 0;

// ---------------- 浮窗落点上下文 ----------------

type PickerCtx =
  | { kind: 'add-main' }
  | { kind: 'compares'; cardId: string };

// （模板存储/纯计算见 ./combos：LPL3.ui.mainCombos 读写、签名、默认名、上限 8）

/** 「全部型号」成组/成卡的配置池：过滤无意义占位配置（仅剩一项时保留） */
const usableRomrams = (nodes: RomramNode[]): RomramNode[] =>
  nodes.filter((r) => r.romram !== '—' || nodes.length === 1);

function selectionsFromCreateDraft(tree: BrandNode[], draft: BoardDraft): ProductSelection[] {
  const selections: ProductSelection[] = [];
  for (const brand of tree) {
    for (const series of brand.series) {
      for (const model of series.models) {
        if (!draft.checked.has(model.modelId)) continue;
        const chosen = draft.chosen.get(model.modelId);
        const node = model.romrams.find((item) => nodeSelKey(item) === chosen) ?? defaultConfigOfModel(model);
        if (node) selections.push({ modelId: node.modelId, romram: node.romram, skuIds: defaultColorSkuIds(node) });
      }
    }
  }
  return selections;
}

function createDraftFromSelections(selections: ProductSelection[]): BoardDraft {
  const chosen = new Map<string, string>();
  const checked = new Set<string>();
  for (const sel of selections.slice(0, 1)) {
    if (checked.has(sel.modelId)) continue;
    checked.add(sel.modelId);
    chosen.set(sel.modelId, selKey(sel));
  }
  return { checked, chosen };
}

// ---------------- 通用小件见 ./pickerBits（与模板编辑浮窗共用同一套视觉语言） ----------------

/** 「匹配竞品」开关 pill（第一百三十一轮更名并删除闪电图标）：选中态 =
 *  功能开（对比区由矩阵驱动），非选中 = 关（手动持有）；置灰 = 无矩阵可依
 *  （非华为主品/空主品） */
function MatchPill({
  label,
  text,
  can,
  tip,
  onClick,
  size = 'sm',
  selected,
}: {
  label: string;
  text: string;
  can: boolean;
  tip: string;
  onClick: () => void;
  size?: 'sm' | 'md';
  selected?: boolean;
}) {
  const md = size === 'md';
  return (
    <Tooltip title={tip} zIndex={TIP_Z}>
      <button
        type="button"
        aria-label={label}
        aria-disabled={!can || undefined}
        aria-pressed={can ? !!selected : undefined}
        className="lpl-pk-ghost"
        onClick={(e) => {
          e.stopPropagation();
          if (can) onClick();
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: md ? 5 : 3,
          height: md ? 26 : 20,
          padding: md ? '0 12px' : '0 8px',
          borderRadius: radius.pill,
          fontSize: md ? 12 : 11,
          fontWeight: 600,
          color: !can ? color.mute : selected ? selectSoftInk : color.body,
          background: selected ? selectSoft : color.canvas,
          border: `1px solid ${selected ? 'rgba(0, 112, 243, 0.35)' : color.hairline}`,
          cursor: can ? 'pointer' : 'not-allowed',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        {text}
      </button>
    </Tooltip>
  );
}

/** 品牌 → 系列 → 型号 → 可选配置树，在当前选择面板内展开。
 *  无配置型号只有三列；价格显示在产品名左侧。 */
function LevelSwitchPopover({
  ctx,
  initialModelId,
  openSignal,
  fit,
  singlePick = false,
  onPicked,
  draftSelections,
  onDraftSelectionsChange,
  toolbarLeading,
  sourceNote,
  footer,
  children,
}: {
  ctx: PickerCtx;
  initialModelId?: string;
  openSignal?: boolean;
  fit?: 'fill' | 'row';
  singlePick?: boolean;
  onPicked?: () => void;
  draftSelections?: ProductSelection[];
  onDraftSelectionsChange?: (selections: ProductSelection[]) => void;
  toolbarLeading?: ReactNode;
  sourceNote?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { state, actions } = useFilters();
  const { setActiveId } = useSlotUi();
  const mains = state.mains;
  const currency = state.currency;
  const narrow = useNarrowViewport();
  const { fullTree } = useTreeData();
  const [open, setOpen] = useState(false);
  const [inlineHost, setInlineHost] = useState<HTMLElement | null>(null);
  const [search, setSearch] = useState('');
  const [tier, setTier] = useState('');
  const [modelSort, setModelSort] = useState<ModelSortMode>('price');
  // ---- 固定骨架：视口宽 + 按未过滤全量树冻结的各列宽；无配置时移除第四列 ----
  // 视口宽只在 resize 时更新（不随渲染读取 window.innerWidth）；骨架只依赖全量树 /
  // 币种 / 对比上下文——与当前路径、搜索、档位、勾选无关
  const [viewportW, setViewportW] = useState(() => (typeof window === 'undefined' ? 1280 : window.innerWidth));
  const comparesCtx = ctx.kind === 'compares';
  const draftMode = draftSelections != null && onDraftSelectionsChange != null;
  const frame = useMemo(
    () => cascadeFrameOf(fullTree, currency, { compareCtx: comparesCtx }),
    [fullTree, currency, comparesCtx],
  );
  // 关闭守卫（2026-11-17 Eason「点击产品点了又立马退出」）：树浮层在人手输入下
  // 开窗 ~250ms 后被无事件背书的关闭请求闪关（自动化单击/双击/事件重放均无法
  // 复现，仅真实长按/连点抖动触发，且同一环境受控点击稳定）。守卫 =
  // onOpenChange(false) 必须有文档级真实按下事件背书才执行：
  //   · 锚点（触发器外壳）外的真实按下 → 放行（点外面关，标准交互）
  //   · 无按下背书，或仅锚点内按下（连点/抖动）且开窗 <400ms → 否决，保持开窗
  // 选品与 Esc 走 pickConfig/closeAll 直关，不经 onOpenChange，不受守卫影响。
  const openedAtRef = useRef(0);
  const lastDownRef = useRef<{ at: number; insideAnchor: boolean }>({ at: 0, insideAnchor: false });
  useEffect(() => {
    if (!open) return;
    const record = (e: Event): void => {
      const t = e.target instanceof Element ? e.target : null;
      lastDownRef.current = { at: Date.now(), insideAnchor: !!t && !!triggerRef.current?.contains(t) };
    };
    document.addEventListener('mousedown', record, true);
    document.addEventListener('pointerdown', record, true);
    document.addEventListener('touchstart', record, true);
    return () => {
      document.removeEventListener('mousedown', record, true);
      document.removeEventListener('pointerdown', record, true);
      document.removeEventListener('touchstart', record, true);
    };
  }, [open]);
  // 本实例浮层类（视口钳回的精确定位用，见 cascadePopSeq 注）
  const popCls = useRef(`lpl-cascade-popover-i${++cascadePopSeq}`).current;
  // 锚点量测（第一百九十轮）：打开与视口变化时记录左右缘，供落位翻转判定
  const triggerRef = useRef<HTMLSpanElement>(null);
  const [trigX, setTrigX] = useState<{ left: number; right: number } | null>(null);
  const closeAll = useCallback((): void => {
    setOpen(false);
    setSearch('');
    setTier('');
  }, []);
  useTopEscClose(open, closeAll);
  useEffect(() => {
    if (!open) return;
    window.dispatchEvent(new CustomEvent('lpl:product-cascade-open', { detail: popCls }));
    const onOtherOpen = (event: Event): void => {
      if ((event as CustomEvent<string>).detail === popCls) return;
      setOpen(false);
      setSearch('');
      setTier('');
    };
    window.addEventListener('lpl:product-cascade-open', onOtherOpen);
    return () => window.removeEventListener('lpl:product-cascade-open', onOtherOpen);
  }, [open, popCls]);

  useEffect(() => {
    if (!open) {
      setTrigX(null);
      return;
    }
    const measure = (): void => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (r) setTrigX({ left: r.left, right: r.right });
      setViewportW(window.innerWidth); // 仅视口变化可重算骨架
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  useEffect(() => {
    setInlineHost(open ? triggerRef.current?.closest<HTMLElement>('[data-testid="selector-overlay"], [data-lpl-picker-panel]') ?? null : null);
  }, [open]);

  useEffect(() => {
    if (openSignal) setOpen(true);
  }, [openSignal]);

  // 开窗时刻统一锚定（含 openSignal 直开路径），供关闭守卫的连点窗口判定
  useEffect(() => {
    if (open) openedAtRef.current = Date.now();
  }, [open]);

  const scopedTree = useMemo(
    () => tier ? filterProductTreeByTier(fullTree, tier, state.countryCode) : fullTree,
    [fullTree, tier, state.countryCode],
  );
  const tree = useMemo(() => searchProductTree(scopedTree, search), [scopedTree, search]);
  const tierOptions = useMemo(
    () => tiersOfScope(state.industry, state.countryCode)
      .map((value) => ({ value, label: tierLabelShort(TIER_LABELS[value] ?? value).replace(/^(入门|旗舰)\s*·\s*/, '') })),
    [state.industry, state.countryCode],
  );

  // 定位（2026-11-27）：打开时定位——优先当前条目的型号路径，否则首个结果；此后
  // 搜索时**当前路径仍有效则原样保留**（各列滚动位置不动），仅当前路径
  // 失效（品牌 / 系列 / 型号被筛掉）才重定位并令各列把新选中行滚入视野
  // （locateEpoch +1）。此前每次搜索 / 换档位都无条件重定位，勾选与筛选都会让列跳动。
  const [path, setPath] = useState<[string, string, string] | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;
  const [locateEpoch, setLocateEpoch] = useState(0);
  useEffect(() => {
    if (!open) return;
    const pathValid = (t: BrandNode[], p: [string, string, string] | null): boolean =>
      !!p && t.some((b) => b.key === p[0] && b.series.some((s) => s.key === p[1] && s.models.some((m) => m.modelId === p[2])));
    if (pathValid(tree, pathRef.current)) return; // 当前路径仍有效：不重定位
    const locate = (t: BrandNode[]): [string, string, string] | null => {
      if (initialModelId) {
        for (const b of t) {
          for (const s of b.series) {
            if (s.models.some((m) => m.modelId === initialModelId)) return [b.key, s.key, initialModelId];
          }
        }
      }
      const b = t[0];
      const s = b?.series[0];
      const m = s?.models[0];
      return b && s && m ? [b.key, s.key, m.modelId] : null;
    };
    setPath(locate(tree));
    setLocateEpoch((e) => e + 1); // 仅当前路径失效才重定位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, search, tier]);

  const brand = tree.find((b) => b.key === path?.[0]) ?? tree[0];
  const series = brand?.series.find((s) => s.key === path?.[1]) ?? brand?.series[0];
  const model = series?.models.find((m) => m.modelId === path?.[2]) ?? series?.models[0];
  const drilledUsable = model ? usableRomrams(model.romrams) : [];
  const modelDegenerate = drilledUsable.length === 1 && drilledUsable[0].romram === '—';
  const activeCard = 'cardId' in ctx ? mains.find((c) => c.id === ctx.cardId) ?? null : null;
  const comparePrices = useMemo(() => currentPricesByGroup(state.industry, state.countryCode), [state.industry, state.countryCode]);
  const nearestCompareModelId = useMemo(() => comparesCtx
    ? nearestSameTierModelId([...comparePrices.values()].map((entry) => ({ sel: entry.sel, usd: entry.price.usd, tier: entry.tier })), activeCard?.main ?? null)
    : null, [comparesCtx, comparePrices, activeCard]);

  const pickConfig = (r: RomramNode): void => {
    if (comparesCtx) return;
    const sel = { modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) };
    if (mains.some((c) => c.main && selKey(c.main) === selKey(sel))) {
      message.info('已在看板中');
      return;
    }
    const created = withAutoOn({ id: newCardId(), main: sel, compares: [] });
    recordMainsChange(`已添加产品组 ${modelNameOf(sel.modelId)}`, mains);
    actions.setMains([...mains, created]);
    setActiveId(created.id);
    setOpen(false);
    if (singlePick) onPicked?.();
  };

  /** 对比区加/移一条；singlePick 时新增一款即完成并关闭。 */
  const toggleCompare = (r: RomramNode): void => {
    if (draftMode) {
      const key = nodeSelKey(r);
      const exists = draftSelections.some((sel) => selKey(sel) === key);
      let next = exists
        ? draftSelections.filter((sel) => selKey(sel) !== key)
        : [...draftSelections, { modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) }];
      if (!exists && ctx.kind === 'add-main') {
        next = [{ modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) }];
      }
      onDraftSelectionsChange(next);
      return;
    }
    if (ctx.kind !== 'compares' || !activeCard) return;
    const card = activeCard;
    const exists = card.compares.find((c) => selKey(c) === nodeSelKey(r));
    if (exists) {
      if (singlePick) {
        message.info('该产品已在当前组');
        return;
      }
      actions.setCardCompares(card.id, card.compares.filter((c) => c !== exists));
      return;
    }
    // 与主品同型号同配置才拦（selKey 级，与编辑浮窗/自动匹配矩阵同口径）；
    // 同型号不同配置允许对比，不按整型号拦
    if (card.main && selKey(card.main) === nodeSelKey(r)) return;
    // 2026-11-27 起对比区不设条数上限（原单图 8 线拦截退役）；自动匹配不关，
    // 新增项由 setCardCompares 登记为手动补充、与矩阵产出并存
    actions.setCardCompares(card.id, [...card.compares, { modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) }]);
    if (singlePick) {
      setOpen(false);
      onPicked?.();
    }
  };

  /** 勾选框通用范式：一组型号下的全部可用配置（型号 = 其配置；系列 / 品牌 = 各型号并集） */
  const configsOfModels = (models: ModelNode[]): RomramNode[] => models.flatMap((m) => usableRomrams(m.romrams));

  /** 节点组勾选态：组内配置全部已选 = checked，部分 = indeterminate。
   *  对比上下文「已选」= 在本卡对比区；主品上下文「已选」= 是看板某组的主分析产品。 */
  const groupCheckState = (nodes: RomramNode[]): CascadeRowItem['checkState'] => {
    if (singlePick || (draftMode && ctx.kind === 'add-main')) return undefined;
    if (!nodes.length) return 'none';
    const picked = new Set(
      draftMode
        ? draftSelections.map(selKey)
        : comparesCtx
          ? (activeCard?.compares ?? []).map(selKey)
          : mains.flatMap((c) => (c.main ? [selKey(c.main)] : [])),
    );
    const hit = nodes.filter((r) => picked.has(nodeSelKey(r))).length;
    return hit === nodes.length ? 'checked' : hit > 0 ? 'indeterminate' : 'none';
  };

  /** 节点组勾选：对比上下文 = 整组加入 / 移出对比区；主品上下文 = 整组逐配置成卡。
   *  主品上下文取消勾选不删组——删组回看板操作，筛选器不做无确认的破坏性写入。 */
  const toggleGroup = (models: ModelNode[], next: boolean): void => {
    const nodes = configsOfModels(models);
    if (!nodes.length) return;
    if (!next) {
      const remove = new Set(nodes.map(nodeSelKey));
      if (draftMode) {
        onDraftSelectionsChange(draftSelections.filter((sel) => !remove.has(selKey(sel))));
        return;
      }
      const card = activeCard;
      if (!comparesCtx || !card) return;
      actions.setCardCompares(card.id, card.compares.filter((c) => !remove.has(selKey(c))));
      return;
    }
    pickAllConfigs(nodes);
  };

  /** 勾选框通用范式（Eason 2026-11-26：品牌 / 系列 / 型号行首复选框取代「＋ 全部型号」
   *  按钮）：主品上下文 = 每配置一张卡；对比上下文 = 每配置一条对比。入参 = 过滤后的
   *  配置节点（档位筛选下语义随筛选收窄）。 */
  const pickAllConfigs = (nodes: RomramNode[]): void => {
    const sels = nodes.map(
      (r): ProductSelection => ({ modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) }),
    );
    if (!sels.length) return;
    if (draftMode) {
      if (ctx.kind === 'add-main') {
        onDraftSelectionsChange(sels.slice(0, 1));
        return;
      }
      const seen = new Set(draftSelections.map(selKey));
      const added = [...draftSelections];
      for (const sel of sels) {
        if (seen.has(selKey(sel))) continue;
        seen.add(selKey(sel));
        added.push(sel);
      }
      onDraftSelectionsChange(added);
      return;
    }
    if (comparesCtx) {
      const card = activeCard;
      if (!card) return;
      const seen = new Set(card.compares.map(selKey));
      const added = [...card.compares];
      for (const sel of sels) {
        // 与主品同型号同配置才跳过（selKey 级）；同型号不同配置可进对比区
        if (card.main && selKey(card.main) === selKey(sel)) continue;
        const k = selKey(sel);
        if (seen.has(k)) continue;
        seen.add(k);
        added.push(sel);
      }
      // 2026-11-27 起不设条数上限：当前结果全量加入（原超配额截断 + 提示退役）
      actions.setCardCompares(card.id, added);
      return;
    }
    const seen = new Set(mains.flatMap((c) => (c.main ? [selKey(c.main)] : [])));
    const cards: MainProduct[] = [];
    for (const sel of sels) {
      const k = selKey(sel);
      if (seen.has(k)) continue;
      seen.add(k);
      // 第一百三十一轮：逐配置成卡同样默认「匹配竞品」（华为主品 = 矩阵填充）
      cards.push(withAutoOn({ id: newCardId(), main: sel, compares: [] }));
    }
    if (!cards.length) {
      // 全部重复：不再静默，与单点路径同口径提示（2026-11-27 起卡数无上限，不再有「命中上限」分支）
      message.info('已在看板中');
      return;
    }
    recordMainsChange(`已添加 ${cards.length} 个产品组`, mains);
    actions.setMains([...mains, ...cards]);
    setActiveId(cards[0].id);
    setOpen(false);
  };

  const columns: CascadeColumnSpec[] = useMemo(() => {
    if (!brand || !series) return [];
    const brandItems: CascadeRowItem[] = tree.map((b) => ({
      key: b.key,
      label: brandLabelOf(b.key),
      leading: <BrandDot brand={b.key} />,
      checkState: groupCheckState(configsOfModels(b.series.flatMap((s) => s.models))),
      onCheckChange: (next) => toggleGroup(b.series.flatMap((s) => s.models), next),
      active: brand.key === b.key,
      onActivate: () => {
        const s = b.series[0];
        setPath([b.key, s?.key ?? '', s?.models[0]?.modelId ?? '']);
      },
    }));
    const seriesItems: CascadeRowItem[] = (brand?.series ?? []).map((s) => ({
      key: s.key,
      label: s.title,
      checkState: groupCheckState(configsOfModels(s.models)),
      onCheckChange: (next) => toggleGroup(s.models, next),
      active: series?.key === s.key,
      onActivate: () => setPath([brand.key, s.key, s.models[0]?.modelId ?? '']),
      trailing: s.eol ? (
        <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: radius.pill, padding: '0 6px', lineHeight: '16px', flexShrink: 0 }}>退市</span>
      ) : undefined,
    }));
    const sortedModels = sortModelNodes(series?.models ?? [], modelSort, currency);
    const priceTextStyle = { flexShrink: 0, width: 72, color: color.body, fontSize: 12, textAlign: 'left' as const, whiteSpace: 'nowrap' as const };
    const modelPriceTag = (node: ModelNode): ReactNode => (
      <span className="tnum" style={priceTextStyle}>{selectionPriceText(defaultConfigOfModel(node), currency)}</span>
    );
    const modelLeading = (node: ModelNode): ReactNode => (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        <BrandDot brand={node.brand} />
        {modelPriceTag(node)}
      </span>
    );
    // 只有 '—'，如 Watch Ultimate 2）型号行即选择叶，直接复用该交互、不再出现
    // 「—」配置列叶子
    const romramRowOf = (r: RomramNode): CascadeRowItem => {
      const key = nodeSelKey(r);
      if ((comparesCtx && activeCard) || (draftMode && ctx.kind === 'add-main')) {
        const card = activeCard;
        const inCompares = draftMode
          ? draftSelections.some((sel) => selKey(sel) === key)
          : (card?.compares ?? []).some((c) => selKey(c) === key);
        // 与主品同型号同配置才算撞主品（selKey 级，拦截/提示/tooltip 同一口径）
        const sameAsMain = !draftMode && card?.main != null && selKey(card.main) === key;
        // 2026-11-27 起对比区不设条数上限：未选中行只在「与主品同组」时禁用
        const disabled = !inCompares && sameAsMain;
        return {
          key: r.key,
          label: r.romram,
          leading: <span className="tnum" style={priceTextStyle}>{selectionPriceText(r, currency)}</span>,
          checkState: singlePick ? undefined : inCompares ? 'checked' : 'none',
          onCheckChange: singlePick ? undefined : () => {
            if (inCompares || !disabled) toggleCompare(r);
          },
          onLabelClick: () => {
            if (!disabled) toggleCompare(r);
          },
          trailing: undefined,
        } satisfies CascadeRowItem;
      }
      const taken = mains.some((c) => c.main != null && selKey(c.main) === key);
      return {
        key: r.key,
        label: r.romram,
        checkState: singlePick ? undefined : taken ? 'checked' : 'none',
        onCheckChange: singlePick ? undefined : (next) => {
          if (next && !taken) pickConfig(r);
        },
        onLabelClick: () => {
          if (!taken) pickConfig(r);
        },
        trailing: undefined,
      } satisfies CascadeRowItem;
    };
    const modelItems: CascadeRowItem[] = sortedModels.map((m) => {
      const nearest = comparesCtx && nearestCompareModelId === m.modelId;
      // 第一百五十三轮：无配置层级的产品（可用配置只有 '—'，如 Watch Ultimate 2）
      // 型号行即选择叶——复用配置行的选择/对比交互与行尾状态，不再出现「—」叶子
      const usable = usableRomrams(m.romrams);
      const directNode = usable.length === 1 && usable[0].romram === '—' ? usable[0] : null;
      if (directNode) {
        const leaf = romramRowOf(directNode);
        return {
          key: m.modelId,
          label: m.label,
          leading: modelLeading(m),
          hint: nearest ? 'nearest' : undefined,
          checkState: leaf.checkState,
          onCheckChange: leaf.onCheckChange,
          onLabelClick: leaf.onLabelClick,
          trailing: (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {m.eol && (
                <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: radius.pill, padding: '0 6px', lineHeight: '16px' }}>退市</span>
              )}
              {leaf.trailing}
            </span>
          ),
        } satisfies CascadeRowItem;
      }
      return {
        key: m.modelId,
        label: m.label,
        leading: modelLeading(m),
        hint: nearest ? 'nearest' : undefined,
        // 勾选框通用范式：勾型号 = 该产品全部配置（原「＋ 全部型号」按钮）
        checkState: groupCheckState(usable),
        onCheckChange: (next) => toggleGroup([m], next),
        active: model?.modelId === m.modelId,
        onActivate: () => setPath([brand.key, series.key, m.modelId]),
        onLabelClick: singlePick || draftMode ? () => {
          const node = defaultConfigOfModel(m);
          if (!node) return;
          if (comparesCtx || draftMode) toggleCompare(node);
          else pickConfig(node);
        } : undefined,
        trailing: (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {m.eol && (
              <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: radius.pill, padding: '0 6px', lineHeight: '16px' }}>退市</span>
            )}
          </span>
        ),
      };
    });
    const romramItems: CascadeRowItem[] = model && !modelDegenerate ? model.romrams.map(romramRowOf) : [];
    return [
      { items: brandItems, width: frame.brand },
      { items: seriesItems, width: frame.series },
      { items: modelItems, width: frame.model },
      ...(!modelDegenerate ? [{ items: romramItems, width: frame.romram, emptyText: model ? '该型号暂无可选配置' : '暂无可选型号' }] : []),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, brand, series, model, ctx, mains, activeCard, modelSort, currency, frame, comparePrices, nearestCompareModelId, singlePick, draftMode, draftSelections]);

  // 浮窗宽 = 当前三 / 四列固定骨架之和 + 内边距；上限 = min(视口 - 48, 1100)。
  // 列宽不随搜索、档位或勾选变化，无配置型号不保留空白第四列。
  const widthCap = Math.min(viewportW - 48, 1100);
  const visibleFrameW = modelDegenerate ? frame.total - frame.romram : frame.total;
  const bodyW = narrow ? Math.max(280, widthCap) : Math.max(360, Math.min(visibleFrameW + 20, widthCap));
  // 落位翻转（第一百九十轮）：锚点左侧放不下浮层宽 → 改锚右缘向左展开
  const placement = trigX ? cascadePlacementOf(trigX.left, bodyW, viewportW) : 'bottomLeft';
  // 浮层钳进视口（2026-11-13 Eason「产品筛选框被遮挡」）：浮层宽 = 当前各列自适应和，
  // 可逼近视口宽（上限 min(vw-48, 1100)）——antd 对超宽浮层的自动平移会把左缘
  // 推出屏幕外（vw=1000、宽 957、锚点居中时实测 left -202，品牌列整列不可达）。
  // 2026-11-18 重写（Eason「弹出的产品筛选器卡片闪现」）：旧 margin 累积式有两条
  // 致命时序——①空组素框路径 popup 初挂时仍处 antd 隐藏态（left:-1000vw），clamp
  // 误判越界写入 marginLeft≈19224 拉回；②antd 随后正式定位的 left 本身混入 -1000vw
  // 残差（实测 -18644，视觉恰被 ① 的 margin 凑对），350ms 兜底 clamp 见「含 margin
  // 已在界内」走复位分支清掉 margin → 浮层瞬间飞回屏外 = 卡片闪现。改判据重写式：
  // 隐藏态（left 含 vw）不判定；检测「style.left 数值 ≠ 视觉位置」即残差污染，
  // 按触发器位置直接重写干净的 fixed 定位（右缘起算优先、放不下翻左侧、钳边距），
  // 不再依赖 margin/transform 叠加，antd 后续重写 left 也由下一轮 clamp 重新纠正。
  useEffect(() => {
    if (!open) return;
    const clamp = (): void => {
      const el = document.querySelector<HTMLElement>(`.${popCls}`);
      if (!el) return;
      if ((el.style.left || '').includes('vw')) return; // antd 隐藏态不判定
      // 2026-11-27：量测改用布局值（offsetWidth / offsetLeft / offsetTop）——不受入场
      // 动画 transform 缩放影响（此前取 getBoundingClientRect：动画中宽偏小、位置偏移，
      // 会被误判越界并按缩放中的宽重写定位，动画结束后再改回 = 弹层跳一下）。
      // 视觉位置必须用布局值而不是 style.left：右对齐落位（bottomRight）时 rc-trigger
      // 写的是 left:auto + right，读 style.left 得不到数值，钳制会整段落空、品牌列被
      // 推出屏幕左侧（真机复现 x = −180）。offsetLeft 同时覆盖 left:auto 落位与残差
      // 污染（style.left 混入 -1000vw 时与布局位置不符）。
      const vw = window.innerWidth;
      const EDGE = 24;
      if (el.style.left === '' && el.style.right === '') return; // rc-trigger 尚未落位
      const popW = el.offsetWidth || Math.round(bodyW);
      const popH = el.offsetHeight;
      const x = el.offsetLeft;
      const declaredText = el.style.left;
      const residual = declaredText !== '' && declaredText !== 'auto' && Math.abs(Number.parseFloat(declaredText) - x) >= 2;
      // 落在 24px 安全边距内且无残差 = 干净，不干预（rc-trigger 自己的翻转 / 平移结果照用）；
      // 越界或有残差才按触发器位置重写干净的 fixed 定位
      const clean = !residual && x >= EDGE - 2 && x + popW <= vw - EDGE + 2;
      if (clean) return;
      const trig = triggerRef.current?.getBoundingClientRect();
      if (!trig || trig.width === 0) return;
      let left = trig.right + 8; // 默认锚触发器右缘右侧
      if (left + popW > vw - EDGE) left = trig.left - popW - 8; // 放不下 → 左侧展开
      left = Math.max(EDGE, Math.min(left, vw - EDGE - popW));
      const top = Math.max(EDGE, Math.min(trig.bottom + 8, window.innerHeight - popH - 24));
      el.style.position = 'fixed';
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.style.marginLeft = '';
    };
    // rc-trigger 每次重写定位（入场动画结束的再对齐、滚动 / 尺寸变化）后立即重新
    // 钳制：此前只靠 350ms 兜底那一次，动画结束到兜底之间会出现「自写位置 →
    // antd 落位 → 再钳回」的可见跳变。钳制写入后判为 clean，不会自激。
    let observer: MutationObserver | null = null;
    const watch = (): void => {
      const el = document.querySelector<HTMLElement>(`.${popCls}`);
      if (!el || typeof MutationObserver === 'undefined') return;
      observer?.disconnect();
      observer = new MutationObserver(clamp);
      observer.observe(el, { attributes: true, attributeFilter: ['style'] });
    };
    clamp();
    const frameId = window.requestAnimationFrame(() => {
      clamp();
      watch();
    });
    const t = window.setTimeout(() => {
      clamp();
      watch();
    }, 350); // antd 落位 / 入场动画稳定后再兜一次
    window.addEventListener('resize', clamp);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(t);
      observer?.disconnect();
      window.removeEventListener('resize', clamp);
    };
  }, [open, bodyW, popCls]);

  const cascadeContent = (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div data-testid="selector-toolbar" style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'stretch' : 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        {toolbarLeading}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span style={{ fontSize: 12, color: color.mute }}>排序方式</span>
          <Segmented
            size={narrow ? 'middle' : 'small'}
            aria-label="排序方式"
            value={modelSort}
            onChange={(v) => setModelSort(v as ModelSortMode)}
            options={[{ label: '价格', value: 'price' }, { label: '名称', value: 'name' }]}
          />
        </span>
        <Input
          allowClear
          size={narrow ? 'middle' : 'small'}
          prefix={<SearchOutlined style={{ color: color.mute }} />}
          placeholder="搜索品牌 / 系列 / 型号 / 容量"
          aria-label="搜索品牌、系列、型号或容量"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: narrow ? undefined : '1 1 150px', width: narrow ? '100%' : undefined, minWidth: 0, height: narrow ? 44 : undefined }}
        />
        <Select
          size={narrow ? 'middle' : 'small'}
          aria-label="价格档位"
          value={tier}
          onChange={setTier}
          style={{ width: narrow ? '100%' : 132, flexShrink: 0 }}
          popupMatchSelectWidth={false}
          getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? node.closest('.ant-popover') ?? document.body}
          options={[{ value: '', label: '全部档位' }, ...tierOptions]}
        />
      </div>
      {sourceNote}
      <div style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0 }}>
        <CascadePanel
          columns={columns}
          fill={!narrow}
          height={POPOVER_H}
          stepped={narrow}
          levelLabels={['品牌', '系列', '产品', ...(!modelDegenerate ? ['配置'] : [])]}
          sticky={!narrow}
          locateEpoch={locateEpoch}
          compact
        />
      </div>
    </div>
  );

  return (
    <>
    <Popover
      trigger="click"
      open={false}
      zIndex={POPOVER_Z}
      destroyOnHidden
      classNames={{ root: `lpl-cascade-popover ${popCls}` }}
      onOpenChange={(o) => {
        if (!o) {
          const now = Date.now();
          const down = lastDownRef.current;
          const witnessed = down.at > 0 && now - down.at < 350; // 开窗后有过真实按下
          const spurious = !witnessed || (down.insideAnchor && now - openedAtRef.current < 400);
          if (spurious) return; // 否决无背书/连点抖动的关闭，保持开窗
        } else {
          openedAtRef.current = Date.now();
          lastDownRef.current = { at: 0, insideAnchor: false };
        }
        setOpen(o);
        setSearch('');
        setTier('');
      }}
      placement={placement}
      styles={{ body: { padding: 10, width: bodyW } }}
      content={cascadeContent}
    >
      {/* 第一百九十轮：触发器外壳——量测锚点位置（落位翻转）；fit 决定外壳
          占位形态，避免内层 flex 布局（主品整框 flex:1 / 对比条整行 / 居中 pill）走样 */}
      <span
        ref={triggerRef}
        aria-expanded={open}
        style={
          fit === 'fill'
            ? { display: 'flex', flex: 1, minWidth: 0 }
            : fit === 'row'
              ? { display: 'flex', minWidth: 0 }
              : { display: 'inline-flex' }
        }
      >
        {children}
      </span>
    </Popover>
    {open && inlineHost && createPortal(
      <div
        data-testid="inline-cascade"
        role="region"
        aria-label="产品选择"
        style={{
          width: '100%',
          maxWidth: '100%',
          overflowX: 'auto',
          overflowY: inlineHost?.matches('[data-testid="selector-overlay"]') ? 'hidden' : undefined,
          height: inlineHost?.matches('[data-testid="selector-overlay"]') ? '100%' : undefined,
          display: inlineHost?.matches('[data-testid="selector-overlay"]') ? 'flex' : undefined,
          flexDirection: inlineHost?.matches('[data-testid="selector-overlay"]') ? 'column' : undefined,
          marginTop: inlineHost?.matches('[data-testid="selector-overlay"]') ? 0 : 8,
          paddingTop: inlineHost?.matches('[data-testid="selector-overlay"]') ? 0 : 10,
          borderTop: inlineHost?.matches('[data-testid="selector-overlay"]') ? 'none' : `1px solid ${color.hairline}`,
        }}
      >
        {cascadeContent}
        {footer}
      </div>,
      inlineHost,
    )}
    </>
  );
}

// ---------------- 产品组条目行 ----------------

function GroupCategoryChip({ sel, model, onChoose }: { sel: ProductSelection; model?: ModelNode; onChoose: (node: RomramNode) => void }) {
  const [open, setOpen] = useState(false);
  const label = configTextOf(sel.romram);
  if (!model || model.romrams.length <= 1) return <RomramChip>{sel.romram}</RomramChip>;
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="bottomLeft"
      zIndex={POPOVER_Z}
      getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
      content={(
        <div role="listbox" aria-label={`配置 ${modelNameOf(sel.modelId)}`} style={{ display: 'grid', gap: 2, minWidth: 144, maxHeight: 240, overflowY: 'auto' }}>
          {model.romrams.map((option) => {
            const selected = selKey(sel) === nodeSelKey(option);
            return (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => { onChoose(option); setOpen(false); }}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 30, padding: '4px 8px', border: 'none', borderRadius: radius.control, background: selected ? selectSoft : color.canvas, color: color.ink, fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
              >
                <span>{configTextOf(option.romram) || '默认'}</span>
                {selected && <CheckOutlined style={{ fontSize: 11, color: selectSoftInk }} />}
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
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 24, padding: '0 8px', borderRadius: radius.pill, fontSize: 12, fontWeight: 600, color: color.body, background: color.canvas, border: `1px solid ${EDITABLE_BORDER}`, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
      >
        {label}<DownOutlined style={{ fontSize: 8 }} />
      </button>
    </Popover>
  );
}

function ProductGroupRow({ card, sel, onOpen }: { card: MainProduct; sel: ProductSelection; onOpen: () => void }) {
  const { state, actions } = useFilters();
  const { fullTree, romramByKey } = useTreeData();
  const brand = brandOfModel(sel.modelId);
  const node = romramByKey.get(`${sel.modelId}|${sel.romram}`);
  const model = fullTree.flatMap((item) => item.series).flatMap((series) => series.models).find((item) => item.modelId === sel.modelId);
  const fullName = [brandLabelOf(brand), modelNameOf(sel.modelId), configTextOf(sel.romram)].filter(Boolean).join(' ');
  const writeSelections = (selections: ProductSelection[]): void => {
    actions.setMains(state.mains.map((item) => item.id === card.id ? withGroupSelections(item, selections, state.countryCode) : item));
  };
  const currentSelections = (): ProductSelection[] => [card.main, ...card.compares].filter((item): item is ProductSelection => item != null);
  const updateSelection = (next: ProductSelection): void => writeSelections(currentSelections().map((item) => item === sel ? next : item));
  const isMain = card.main === sel;
  // C4（2026-12-01）：每个产品一行（行高 28）——色点 + 品牌（mute）+ 型号（ink 13/500）+ 配置 chip + 版本 chip
  // + 价格（tnum，左对齐，Kimi #9）+ 删除；行与行之间 hairline 分隔；放不下时型号省略、悬停看全名
  return (
    <div
      data-testid="product-group-row"
      data-main={isMain ? 'true' : undefined}
      className="lpl-product-row lpl-pk-edit"
      onClick={(event) => { event.stopPropagation(); onOpen(); }}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', columnGap: 6, minWidth: 0, minHeight: 28, padding: '0 2px', borderTop: `1px solid ${color.hairline}` }}
    >
      <button
        type="button"
        data-testid="product-group-select-trigger"
        aria-label={`编辑产品组：${fullName}`}
        title={`${fullName} · 点击编辑整个产品组`}
        onClick={(event) => { event.stopPropagation(); onOpen(); }}
        style={{ display: 'inline-flex', alignItems: 'center', flex: '1 1 auto', gap: 6, minWidth: 0, height: 28, padding: 0, border: 'none', background: 'transparent', color: color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
      >
        <BrandDot brand={brand} />
        <span style={{ flexShrink: 0, fontSize: 12, color: color.mute }}>{brandLabelOf(brand)}</span>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, fontWeight: 500, color: color.ink }}>{modelNameOf(sel.modelId)}</span>
      </button>
      {configTextOf(sel.romram) && (
        <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} style={{ display: 'inline-flex', flexShrink: 0 }}>
          <GroupCategoryChip sel={sel} model={model} onChoose={(next) => updateSelection(remapSelection(sel, node, next))} />
        </span>
      )}
      <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} style={{ display: 'inline-flex', flexShrink: 0 }}>
        <ColorChip
          node={node}
          skuIds={sel.skuIds}
          tone="soft"
          currency={state.currency}
          onToggle={(skuId, next) => {
            const skuIds = next ? [...new Set([...sel.skuIds, skuId])] : sel.skuIds.filter((id) => id !== skuId);
            if (skuIds.length) updateSelection({ ...sel, skuIds });
          }}
          onReset={() => {
            if (node) updateSelection({ ...sel, skuIds: defaultColorSkuIds(node) });
          }}
        />
      </span>
      <span data-testid="product-group-price" className="tnum" style={{ width: 64, flexShrink: 0, textAlign: 'left', fontFamily: font.family, fontVariantNumeric: 'tabular-nums', fontSize: 12, color: referencePriceOf(node, state.currency) == null ? color.mute : color.body, whiteSpace: 'nowrap' }}>
        {selectionPriceText(node, state.currency)}
      </span>
      <span className="lpl-row-delete" onClick={(event) => event.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, flexShrink: 0 }}>
        <DeleteX
          label={`移除产品 ${fullName}`}
          size={10}
          onClick={() => {
            recordMainsChange(`已移除 ${modelNameOf(sel.modelId)}`, state.mains);
            writeSelections(currentSelections().filter((item) => item !== sel));
          }}
        />
      </span>
    </div>
  );
}

// ---------------- 分析对部件 ----------------

export default function ProductPickerFlyout({
  open,
  onOpenChange,
  children,
  showSlots = false,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  children: ReactNode;
  showSlots?: boolean;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  // 内层选品器开着的视图：null = 没开；'recommend' = 按档位（推荐）；'all' = 按产品（级联）。
  // 2026-12-01 修「露底」：只有「按产品」需要整屏高的面板（级联列在里面纵滚）；「按档位」内容只有
  // 约三分之一高，面板再撑整屏就会多出一大块空白、页面从底部 24px 的缝里露出来——改为面板高度贴合内容。
  const [selectorViewOpen, setSelectorViewOpen] = useState<null | 'recommend' | 'all'>(null);
  const selectorOpen = selectorViewOpen != null;
  const panelFullHeight = selectorViewOpen === 'all';
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean; bottom: number; maxH: number } | null>(null);
  const didFocusRef = useRef(false);
  // 第一百九十轮（外部 UX 审计落地）：退场动画——open 变假先挂 .lpl-fade-out
  // 播 140ms 淡出再卸载（与 160ms 入场对称，克制的同款动效语言）；开启减少
  // 动态效果时等待归零，退场瞬时。closing 期间保留最后一帧落位。
  const [renderState, setRenderState] = useState<'closed' | 'open' | 'closing'>('closed');
  useEffect(() => {
    if (!open) setSelectorViewOpen(null);
  }, [open]);
  useEffect(() => {
    if (open) {
      setRenderState('open');
      return;
    }
    setRenderState((s) => (s === 'open' ? 'closing' : s));
  }, [open]);
  useEffect(() => {
    if (renderState !== 'closing') return;
    const t = window.setTimeout(() => setRenderState('closed'), prefersReducedMotion() ? 0 : PANEL_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [renderState]);
  useEffect(() => {
    if (renderState !== 'closed') return;
    setHost(null);
    setPos(null);
    didFocusRef.current = false;
  }, [renderState]);

  useEffect(() => {
    if (!open) return;
    const measure = (): void => {
      setHost(document.body);
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(960, vw - 48);
      const placement = panelPlacementOf(rect.top, rect.bottom, vw, vh);
      const clamp = clampPanelPos(rect.left, placement.above ? PICKER_EDGE : placement.top, width, vw, vh);
      setPos({ left: clamp.left, top: placement.top, above: placement.above, bottom: placement.bottom, maxH: placement.maxH });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, { capture: true });
    };
  }, [open]);

  // 焦点归还（第一百八十五轮）：打开时记下触发器（页内「选择产品」钮），
  // 关闭——含 Esc / 外点，走同一卸载路径——时把焦点还回去；触发器已不在
  // 文档中则跳过
  useEffect(() => {
    if (!open) return;
    const restore = captureFocusRestore();
    return () => restore();
  }, [open]);

  useEffect(() => {
    if (!open || !pos || didFocusRef.current) return;
    didFocusRef.current = true;
    panelRef.current?.focus();
  }, [open, pos]);

  // 外点关闭：锚点与本浮层内的点击（含嵌套树浮窗/颜色浮层/轻确认/模板编辑
  // 浮窗）不关——编辑浮窗是挂在 body 上的独立定位层，须显式放行
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (anchorRef.current?.contains(t)) return;
      if (t.closest('[data-lpl-picker-panel]')) return;
      if (t.closest('[data-lpl-template-editor]')) return;
      if (t.closest('.ant-popover')) return;
      if (t.closest('.ant-popconfirm')) return;
      if (t.closest('.ant-select-dropdown, .ant-dropdown')) return;
      if (t.closest('.ant-modal') || t.closest('.ant-modal-mask')) return;
      onOpenChange(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, onOpenChange]);

  // Esc 关闭：内层弹层（存为模板 Modal / 树·颜色浮层 / 轻确认 / 下拉）可见时
  // 先让内层处理；模板编辑浮窗在场同样让位（其自身监听 Esc 收起自己）
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-lpl-template-editor]')) return;
      if (innerLayerOpen()) return;
      onOpenChange(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  return (
    <>
      <span ref={anchorRef} style={{ display: 'inline-flex', flex: 1, minWidth: 0 }}>
        {children}
      </span>
      {renderState !== 'closed' &&
        host &&
        createPortal(
            <div
              ref={panelRef}
              data-lpl-picker-panel
              className={renderState === 'closing' ? 'lpl-fade-out' : 'lpl-fade-in'}
              id="product-picker-dropdown"
              role="dialog"
              aria-label="产业与产品"
              data-testid="product-picker-dropdown"
              tabIndex={-1}
              style={{
                position: 'fixed',
                left: pos?.left,
                top: pos?.above ? undefined : pos?.top,
                bottom: pos?.above ? pos.bottom : undefined,
                width: 'min(960px, calc(100vw - 48px))',
                height: panelFullHeight ? pos?.maxH : undefined,
                maxHeight: pos?.maxH,
                overflowY: panelFullHeight ? 'hidden' : 'auto',
                zIndex: PANEL_Z,
                background: color.canvas,
                borderRadius: radius.card,
                border: `1px solid ${color.hairline}`,
                boxShadow: shadow.l2,
                padding: 12,
                boxSizing: 'border-box',
                transformOrigin: pos?.above ? 'bottom left' : 'top left',
              }}
            >
            <PickerPanel showFooterAddMain={!showSlots} showSlots={showSlots} onSelectorOpenChange={(open, view) => setSelectorViewOpen(open ? (view ?? 'recommend') : null)} />
          </div>,
          host,
        )}
    </>
  );
}

// ---------------- 「存为模板」名称弹窗（卸载式） ----------------

/** dialog 为空时整个 Modal 不挂载（防 antd5 + StrictMode 关闭后遮罩残留惯例） */
function SaveTemplateDialog({
  dialog,
  onChangeValue,
  onOk,
  onCancel,
}: {
  dialog: { value: string; cards: MainProduct[]; updating: boolean } | null;
  onChangeValue: (v: string) => void;
  onOk: () => void;
  onCancel: () => void;
}) {
  if (dialog == null) return null;
  return (
    <Modal
      open
      title={dialog.updating ? '更新模板' : '存为模板'}
      okText="保存"
      cancelText="取消"
      zIndex={POPOVER_Z}
      width={420}
      okButtonProps={{ disabled: !dialog.value.trim() }}
      onOk={onOk}
      onCancel={onCancel}
    >
      {/* 范围说明（第一百四十二轮追补）：确认前最后一眼可见「存的是什么范围」 */}
      <div style={{ fontSize: 12, color: color.mute, marginBottom: 10 }}>
        {dialog.cards.length > 1
          ? `将保存当前全部 ${dialog.cards.length} 组产品对`
          : dialog.cards[0]?.main
            ? `将保存该组：${[modelNameOf(dialog.cards[0].main.modelId), configTextOf(dialog.cards[0].main.romram)].filter(Boolean).join(' ')}`
            : '将保存该组'}
      </div>
      <Input
        value={dialog.value}
        placeholder="模板名称"
        maxLength={40}
        autoFocus
        onChange={(e) => onChangeValue(e.target.value)}
        onPressEnter={onOk}
      />
    </Modal>
  );
}

/** 产业范围与产品组编辑；按产品维护整组多选草稿，按档位负责主关注品与竞品联动。 */
/** 筛选方式下方的来源说明（C2）：一句话 + 图标，12px mute */
function SourceNote({ view, mainSel, countryCode }: { view: 'recommend' | 'all'; mainSel: ProductSelection | null; countryCode: string }) {
  let text: string;
  if (view === 'recommend') text = '竞品来自 · 按价格自动匹配：同档位 + 价格最近';
  else if (mainSel && isHuaweiModel(mainSel.modelId) && benchmarkSkuIdsFor(mainSel.modelId, mainSel.romram, countryCode).length === 0) {
    text = '该主品未配置对标，可手动添加竞品或切到按档位';
  } else text = '竞品来自 · 人工对标表（数据管理 → 竞品对标）';
  return (
    <div data-testid="selector-source-note" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '-2px 0 8px', fontSize: 12, lineHeight: '16px', color: color.mute, flexShrink: 0 }}>
      <InfoCircleOutlined aria-hidden style={{ fontSize: 12 }} />
      <span>{text}</span>
    </div>
  );
}

export function PickerPanel({ showFooterAddMain = true, showSlots = false, onSelectorOpenChange }: { showFooterAddMain?: boolean; showSlots?: boolean; onSelectorOpenChange?: (open: boolean, view?: 'recommend' | 'all') => void }) {
  const { state, actions } = useFilters();
  const { fullTree } = useTreeData();
  const narrow = useNarrowViewport();
  const industry = state.industry;
  const { activeId, targetGroupId, setTargetGroupId } = useSlotUi();
  const currentGroupId = state.mains.some((card) => card.id === activeId) ? activeId : targetGroupId;
  const [selectorGroupId, setSelectorGroupId] = useState<string | null>(null);
  const [selectorMode, setSelectorMode] = useState<'append' | 'create' | null>(null);
  const selectorModeRef = useRef<'append' | 'create' | null>(null);
  const updateSelectorMode = (next: 'append' | 'create' | null): void => {
    selectorModeRef.current = next;
    setSelectorMode(next);
  };
  const selectorOverlayRef = useRef<HTMLElement | null>(null);
  const [selectorView, setSelectorView] = useState<'recommend' | 'all'>('recommend');
  const recommendView = selectorView === 'recommend';
  // 按档位选品区的高度：原先 = （整屏面板高 − 内边距 − 头部两行）的 1/3 − 18，按视口高换算后与原来同高
  // （视口 1100 时 252px，正好三行候选 + 底部确认栏），下限 280、上限 520；窄屏换行时由 useNarrowViewport 触发重算。
  const recommendBoardHeight = `${Math.max(280, Math.min(520, Math.round((typeof window === 'undefined' ? 900 : window.innerHeight) / 3 - 115)))}px`;
  const [groupDraft, setGroupDraft] = useState<ProductSelection[]>([]);
  const [createBoardDraft, setCreateBoardDraft] = useState<BoardDraft>({ checked: new Set(), chosen: new Map() });
  const [createReady, setCreateReady] = useState(false);
  const createApplyRef = useRef<(() => void) | null>(null);
  const [appendSync, setAppendSync] = useState<{ token: number; selections: ProductSelection[] }>({ token: 0, selections: [] });
  const tierSelectionsRef = useRef<ProductSelection[]>([]);
  const referenceGroupRef = useRef<MainProduct | null>(null);
  useEffect(() => {
    onSelectorOpenChange?.(selectorMode != null, selectorMode != null ? selectorView : undefined);
  }, [selectorMode, selectorView, onSelectorOpenChange]);
  useEffect(() => () => onSelectorOpenChange?.(false), [onSelectorOpenChange]);
  useEffect(() => {
    const group = state.mains.find((card) => card.id === currentGroupId && card.main);
    if (group) referenceGroupRef.current = group;
  }, [state.mains, currentGroupId]);
  useEffect(() => {
    if (selectorMode !== 'create' && selectorGroupId && currentGroupId && selectorGroupId !== currentGroupId) setSelectorGroupId(currentGroupId);
  }, [currentGroupId, selectorGroupId, selectorMode]);
  useEffect(() => {
    const onCascadeOpen = (event: Event): void => {
      const source = (event as CustomEvent<string>).detail;
      if (source === 'workspace' || selectorView !== 'recommend') return;
      updateSelectorMode(null);
    };
    window.addEventListener('lpl:product-cascade-open', onCascadeOpen);
    return () => window.removeEventListener('lpl:product-cascade-open', onCascadeOpen);
  }, [selectorView]);
  const openSelector = (cardId: string, view: 'recommend' | 'all' = 'recommend'): void => {
    setTargetGroupId(cardId);
    window.dispatchEvent(new CustomEvent('lpl:product-cascade-open', { detail: 'workspace' }));
    setSelectorGroupId(cardId);
    updateSelectorMode('append');
    setSelectorView(view);
    const card = state.mains.find((item) => item.id === cardId);
    const selections = selectorGroupId === cardId && tierSelectionsRef.current.length
      ? tierSelectionsRef.current
      : card ? [card.main, ...card.compares].filter((sel): sel is ProductSelection => sel != null) : [];
    setGroupDraft(selections);
    tierSelectionsRef.current = selections;
    setAppendSync((current) => ({ token: current.token + 1, selections }));
  };
  const openProductSelector = (cardId: string): void => {
    if (selectorModeRef.current === 'append' && selectorGroupId === cardId && selectorView === 'all') {
      updateSelectorMode(null);
      return;
    }
    openSelector(cardId, 'all');
  };
  const openGroupSelector = (cardId: string): void => {
    if (selectorModeRef.current === 'append' && selectorGroupId === cardId) {
      updateSelectorMode(null);
      return;
    }
    openSelector(cardId);
  };
  const openCreateSelector = (): void => {
    window.dispatchEvent(new CustomEvent('lpl:product-cascade-open', { detail: 'workspace' }));
    setSelectorGroupId(null);
    updateSelectorMode('create');
    setSelectorView('recommend');
  };
  const changeSelectorView = (next: 'recommend' | 'all'): void => {
    if (next === selectorView) return;
    if (selectorMode === 'append' && next === 'all') setGroupDraft(tierSelectionsRef.current);
    if (selectorMode === 'append' && next === 'recommend') {
      setAppendSync((current) => ({ token: current.token + 1, selections: groupDraft }));
    }
    setSelectorView(next);
  };
  const deleteGroup = (groupId: string): void => {
    if (selectorGroupId === groupId || state.mains.length <= 1) updateSelectorMode(null);
  };
  useEffect(() => {
    if (!selectorMode) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || innerLayerOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      updateSelectorMode(null);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [selectorMode]);
  useEffect(() => {
    if (!selectorMode) return;
    const onPointer = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || selectorOverlayRef.current?.contains(target)) return;
      if (target.closest('.ant-popover, .ant-popconfirm, .ant-select-dropdown, .ant-dropdown, .ant-modal')) return;
      if (target.closest('[data-testid="group-slot"], [data-testid="product-group-row"], [data-testid="inline-cascade"], [aria-label="添加产品组"]')) return;
      updateSelectorMode(null);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [selectorMode]);
  const available = useMemo(() => new Set<Industry>(industriesOfCountry(state.countryCode)), [state.countryCode]);
  const industryOptions = INDUSTRY_ORDER.map((ind) => ({
    label: INDUSTRY_LABELS[ind],
    value: ind,
    disabled: !available.has(ind),
  }));
  const selectorCard = state.mains.find((card) => card.id === selectorGroupId) ?? null;
  const createProductDraft = useMemo(() => selectionsFromCreateDraft(fullTree, createBoardDraft), [fullTree, createBoardDraft]);
  const selectorModeSwitch = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      <span style={{ fontSize: 12, color: color.mute }}>筛选方式</span>
      <Segmented
        size="small"
        aria-label="筛选方式"
        value={selectorView}
        onChange={(value) => changeSelectorView(value as 'recommend' | 'all')}
        options={[{ label: '按档位', value: 'recommend' }, { label: '按产品', value: 'all' }]}
      />
    </span>
  );
  const industryControls = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span id="lpl-picker-industry-label" style={{ fontSize: 12, color: color.mute, flexShrink: 0 }}>产业</span>
      <ConfigProvider theme={filterBarTheme}>
        <Segmented
          aria-labelledby="lpl-picker-industry-label"
          value={industry}
          onChange={(v) => actions.set({ industry: v as Industry })}
          options={industryOptions}
          size="small"
        />
      </ConfigProvider>
    </div>
  );

  return (
    <div style={{ position: 'relative', minWidth: 0, height: selectorMode ? '100%' : undefined }}>
      {showSlots ? (
        <GroupSlotStrip
          leading={industryControls}
          onOpenGroup={openGroupSelector}
          onDeleteGroup={deleteGroup}
          renderProjectionSelection={(source, sel) => (
            <ProductGroupRow card={source} sel={sel} onOpen={() => openProductSelector(source.id)} />
          )}
          action={(
            <Tooltip title="选择一个主关注品并添加一个产品组，可切到按产品查找" zIndex={TIP_Z}>
              <span style={{ display: 'flex', flex: 1, minWidth: 0 }}>
                <button
                  type="button"
                  aria-label="添加产品组"
                  className="lpl-pk-ghost"
                  onClick={openCreateSelector}
                  style={{ display: 'flex', flexDirection: state.mains.length ? 'column' : 'row', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', minHeight: state.mains.length ? undefined : 36, padding: state.mains.length ? '8px 4px' : '0 16px', border: `1px solid ${state.mains.length ? color.hairline : color.ink}`, borderRadius: radius.control, background: state.mains.length ? color.canvasSoft2 : color.ink, color: state.mains.length ? color.body : color.onPrimary, fontSize: state.mains.length ? 12 : 13, fontWeight: state.mains.length ? 400 : 600, lineHeight: '16px', cursor: 'pointer' }}
                >
                  <PlusOutlined aria-hidden style={{ fontSize: 13 }} />
                  <span>{state.mains.length ? <>添加<br />产品组</> : '添加产品组'}</span>
                </button>
              </span>
            </Tooltip>
          )}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'stretch' : 'center', gap: 8, marginBottom: 8 }}>
          {industryControls}
        </div>
      )}
      {selectorMode && (
        <section
          ref={selectorOverlayRef}
          data-testid="selector-overlay"
          aria-label={selectorMode === 'create' ? '添加产品组' : '编辑产品组'}
          style={{ position: recommendView ? 'relative' : 'absolute', top: recommendView ? undefined : showSlots ? 40 : narrow ? 64 : 36, left: recommendView ? undefined : 0, right: recommendView ? undefined : 0, zIndex: recommendView ? undefined : POPOVER_Z, flex: recommendView ? '0 0 auto' : undefined, height: recommendView ? recommendBoardHeight : narrow && !showSlots ? 'calc(100% - 76px)' : 'calc(100% - 52px)', minHeight: recommendView ? 280 : undefined, maxHeight: recommendView ? undefined : narrow && !showSlots ? 'calc(100% - 76px)' : 'calc(100% - 52px)', overflowY: 'hidden', overscrollBehaviorY: 'contain', display: 'flex', flexDirection: 'column', padding: 12, border: `1px solid ${color.hairline}`, borderRadius: radius.modal, background: color.canvas, boxShadow: shadow.l5, boxSizing: 'border-box' }}
        >
          <div hidden={selectorView !== 'recommend'} style={{ display: selectorView === 'recommend' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <TierBoardPicker
              key={selectorMode}
              groupId={selectorGroupId}
              mode={selectorMode === 'create' ? 'create' : 'append'}
              toolbarLeading={selectorModeSwitch}
              sourceNote={<SourceNote view="recommend" mainSel={null} countryCode={state.countryCode} />}
              syncAppendDraft={appendSync}
              onAppendSelectionsChange={(selections) => { tierSelectionsRef.current = selections; }}
              sharedCreateDraft={createBoardDraft}
              onSharedCreateDraftChange={setCreateBoardDraft}
              createApplyRef={createApplyRef}
              onCreatePreviewChange={(groups) => setCreateReady(groups.length === 1)}
              onApplied={() => {
                if (selectorMode === 'create') {
                  setCreateBoardDraft({ checked: new Set(), chosen: new Map() });
                  setCreateReady(false);
                }
                updateSelectorMode(null);
              }}
            />
          </div>
          {selectorView === 'all' && selectorMode === 'append' && selectorCard && (
            <div data-testid="group-multi-selector" style={{ display: 'contents' }}>
              <LevelSwitchPopover
                ctx={{ kind: 'compares', cardId: selectorCard.id }}
                initialModelId={selectorCard.main?.modelId}
                openSignal
                toolbarLeading={selectorModeSwitch}
                sourceNote={<SourceNote view="all" mainSel={selectorCard.main} countryCode={state.countryCode} />}
                draftSelections={groupDraft}
                onDraftSelectionsChange={setGroupDraft}
                footer={(
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, paddingTop: 8, borderTop: `1px solid ${color.hairline}` }}>
                    <span role="status" style={{ fontSize: 12, color: color.body }}>已选 {groupDraft.length} 款</span>
                    <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 8 }}>
                      <button type="button" onClick={() => updateSelectorMode(null)} style={{ minHeight: 30, padding: '0 12px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.body, cursor: 'pointer' }}>取消</button>
                      <button
                        type="button"
                        onClick={() => {
                          const previous = state.mains;
                          recordMainsChange('已更新产品组', previous);
                          actions.setMains(previous.map((item) => item.id === selectorCard.id ? withGroupSelections(item, groupDraft, state.countryCode) : item));
                          updateSelectorMode(null);
                        }}
                        style={{ minHeight: 30, padding: '0 12px', border: `1px solid ${color.ink}`, borderRadius: radius.control, background: color.ink, color: color.onPrimary, cursor: 'pointer' }}
                      >
                        应用产品组
                      </button>
                    </span>
                  </div>
                )}
              >
                <span aria-hidden style={{ display: 'inline-block', width: 0, height: 0 }} />
              </LevelSwitchPopover>
            </div>
          )}
          {selectorView === 'all' && selectorMode === 'create' && (
            <LevelSwitchPopover
              ctx={{ kind: 'add-main' }}
              initialModelId={referenceGroupRef.current?.main?.modelId}
              openSignal
              toolbarLeading={selectorModeSwitch}
              sourceNote={<SourceNote view="all" mainSel={null} countryCode={state.countryCode} />}
              draftSelections={createProductDraft}
              onDraftSelectionsChange={(selections) => setCreateBoardDraft(createDraftFromSelections(selections))}
              footer={(
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, paddingTop: 8, borderTop: `1px solid ${color.hairline}` }}>
                  <span role="status" style={{ fontSize: 12, color: color.body }}>已选 {createProductDraft.length} 款主关注品</span>
                  <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 8 }}>
                    <button type="button" onClick={() => updateSelectorMode(null)} style={{ minHeight: 30, padding: '0 12px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.body, cursor: 'pointer' }}>取消</button>
                    <button
                      type="button"
                      disabled={!createReady}
                      onClick={() => createApplyRef.current?.()}
                      style={{ minHeight: 30, padding: '0 12px', border: `1px solid ${color.ink}`, borderRadius: radius.control, background: color.ink, color: color.onPrimary, cursor: createReady ? 'pointer' : 'not-allowed', opacity: createReady ? 1 : 0.5 }}
                    >
                      确认添加 1 个产品组
                    </button>
                  </span>
                </div>
              )}
            >
              <span aria-hidden style={{ display: 'inline-block', width: 0, height: 0 }} />
            </LevelSwitchPopover>
          )}
        </section>
      )}
      <MainsUndoBar />
      <div hidden={!!selectorMode}>
        <ComparePanelBody showFooterAddMain={showFooterAddMain} onOpenSelector={openSelector} onCreateGroup={openCreateSelector} />
      </div>
    </div>
  );
}

interface SlotGroupEditorProps {
  card: MainProduct;
  hostId?: string;
  openSaveDialog: (cards: MainProduct[]) => void;
  onOpenSelector: (cardId: string, view?: 'recommend' | 'all') => void;
}

function SlotGroupEditor({ card, hostId, onOpenSelector }: SlotGroupEditorProps) {
  const { activeId, setActiveId, setTargetGroupId, onOpenChange } = useSlotUi();
  const selections = [card.main, ...card.compares].filter((sel): sel is ProductSelection => sel != null);
  const openGroup = (): void => onOpenSelector(card.id, 'all');
  return (
    <div
      data-testid="slot-group-editor"
      onClick={() => {
        const nextId = hostId ?? card.id;
        if (activeId !== nextId) setActiveId(nextId);
        setTargetGroupId(card.id);
        onOpenChange(true);
      }}
      onKeyDown={(event) => event.stopPropagation()}
      style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}
    >
      <div className="lpl-group-rows" style={{ display: 'flex', flexDirection: 'column', maxHeight: 220, overflowY: 'auto' }}>
        {selections.map((sel) => <ProductGroupRow key={selKey(sel)} card={card} sel={sel} onOpen={openGroup} />)}
      </div>
    </div>
  );
}

function SlotActions({ card, openSaveDialog }: { card: MainProduct; openSaveDialog: (cards: MainProduct[]) => void }) {
  const { actions } = useFilters();
  const main = card.main;
  const can = main != null && isHuaweiModel(main.modelId);
  const auto = !!card.auto;
  if (!main) return null;
  const label = modelNameOf(main.modelId);
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
      menu={{
        items: [
          {
            key: 'auto',
            disabled: !can,
            label: <span role="menuitemcheckbox" aria-checked={auto} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span style={{ width: 14 }}>{auto ? <CheckOutlined style={{ fontSize: 11 }} /> : null}</span>自动匹配</span>,
          },
          { key: 'save', label: '存为模板' },
        ],
        onClick: ({ key, domEvent }) => {
          domEvent.stopPropagation();
          if (key === 'auto') {
            if (can) actions.autoMatchCard(card.id);
            return;
          }
          if (key === 'save') openSaveDialog([card]);
        },
      }}
    >
      <button
        type="button"
        aria-label={`图位操作 ${label}`}
        title="图位操作"
        className="lpl-pk-ghost"
        onClick={(event) => event.stopPropagation()}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, padding: 0, border: 'none', borderRadius: radius.control, background: 'transparent', color: color.mute, cursor: 'pointer' }}
      >
        <MoreOutlined style={{ fontSize: 13 }} />
      </button>
    </Dropdown>
  );
}

function SlotEditorMount(props: SlotGroupEditorProps & { hostId?: string }) {
  const { state } = useFilters();
  const [hosts, setHosts] = useState<{ editor: HTMLElement | null; actions: HTMLElement | null }>({ editor: null, actions: null });
  useLayoutEffect(() => {
    const root = document.querySelector<HTMLElement>(`[data-slot-id="${props.hostId ?? props.card.id}"]`);
    setHosts({
      editor: root?.querySelector<HTMLElement>('[data-slot-editor-host]') ?? null,
      actions: root?.querySelector<HTMLElement>('[data-slot-actions-host]') ?? null,
    });
  }, [props.hostId, props.card.id, state.viewMode, state.columns.groupBy]);
  return (
    <>
      {hosts.editor && createPortal(<SlotGroupEditor {...props} />, hosts.editor)}
      {hosts.actions && createPortal(<SlotActions card={props.card} openSaveDialog={props.openSaveDialog} />, hosts.actions)}
    </>
  );
}

/** 产品对标编辑区（原 PickerPanel 主体：模板行 + 主分析卡列表） */
function ComparePanelBody({ showFooterAddMain, onOpenSelector, onCreateGroup }: { showFooterAddMain: boolean; onOpenSelector: (cardId: string, view?: 'recommend' | 'all') => void; onCreateGroup: () => void }) {
  const { state, actions } = useFilters();
  const { activeId, targetGroupId } = useSlotUi();
  const mains = state.mains;
  const currentGroupId = mains.some((card) => card.id === activeId) ? activeId : targetGroupId;
  const visibleMains = currentGroupId ? mains.filter((card) => card.id === currentGroupId) : mains;

  // ---- 模板（显式保存的产品对/模板组；「＋模板」顶栏与卡级恒弹名称窗——
  //      同内容签名已存在时预填现有名称、确认后原位更新；chip 尾段「＋」 =
  //      加入当前选择：主品已在的组只补缺失对比） ----
  // 模板跟着产业走（第一百五十四轮）：本列表只含当前产业的模板，切产业即重读
  const industry = state.industry;
  const [combos, setCombos] = useState<StoredCombo[]>(() => readCombosOf(industry));
  useEffect(() => {
    setCombos(readCombosOf(industry));
  }, [industry]);
  // 「＋模板」名称弹窗（cards = 待保存的卡；updating = 同签名已存在、确认后原位更新）
  const [dialog, setDialog] = useState<{ value: string; cards: MainProduct[]; updating: boolean } | null>(null);
  // 模板编辑浮窗（持当前模板对象；编辑中每次改动替换该对象）
  const [editing, setEditing] = useState<StoredCombo | null>(null);

  const persistCombos = (next: StoredCombo[]): void => {
    setCombos(next);
    writeCombosOf(industry, next);
  };

  /** 保存为模板：内容签名已存在 = 原位更新；否则插到最前，超限淘汰最旧。
   *  成功后轻反馈（第一百四十二轮追补）：把「按钮 → 存到模板区」的因果补上 */
  const saveTemplate = (label: string, cards: MainProduct[] = mains): void => {
    const name = label.trim() || defaultTemplateName(cards);
    const sig = comboSignature(cards);
    const entry: StoredCombo = { label: name, cards: cards.map((c) => ({ ...c })) };
    const idx = combos.findIndex((c) => comboSignature(c.cards) === sig);
    persistCombos((idx >= 0 ? combos.map((c, i) => (i === idx ? entry : c)) : [entry, ...combos]).slice(0, TEMPLATE_CAP));
    const scope = cards.length > 1 ? ` · ${cards.length} 组` : '';
    message.success(`${idx >= 0 ? '已更新模板' : '已存为模板'}「${name}」${scope}`);
  };

  /** 「＋模板」恒弹名称窗：同内容签名已存在 = 预填其现有名称（原位更新），
   *  否则预填默认名（整份当前选择 / 卡级单组各自按主品名等规则取默认） */
  const openSaveDialog = (cards: MainProduct[]): void => {
    const sig = comboSignature(cards);
    const existing = combos.find((x) => comboSignature(x.cards) === sig);
    setDialog({ value: existing ? existing.label : defaultTemplateName(cards), cards, updating: existing != null });
  };

  /** 模板编辑浮窗「改动即存」：写回原位置（高频改动——改名逐键、增删对比——
   *  用函数式更新避免闭包里的 combos 过期丢补丁；写存储与状态同源） */
  const patchCombo = (prev: StoredCombo, next: StoredCombo): void => {
    setCombos((list) => {
      const idx = list.findIndex((c) => c === prev);
      if (idx < 0) return list;
      const nextList = list.map((c, i) => (i === idx ? next : c));
      writeCombosOf(industry, nextList);
      return nextList;
    });
    setEditing((e) => (e === prev ? next : e));
  };

  const removeCombo = (target: StoredCombo): void => {
    setCombos((list) => {
    const nextList = list.filter((c) => c !== target);
      writeCombosOf(industry, nextList);
      return nextList;
    });
    setEditing((e) => (e === target ? null : e));
  };

  const confirmDialog = (): void => {
    if (!dialog) return;
    // 与 OK 按钮同口径拦空名：Input 回车不感知按钮禁用，漏拦会以默认名静默保存
    if (!dialog.value.trim()) return;
    saveTemplate(dialog.value, dialog.cards);
    setDialog(null);
  };

  /** 模板卡入看板前的数据收口：模板可能落后于数据换代（SKU 空间已更换），
   *  主品已不在当前国家+产业的整卡丢弃（卡必须有主品，与存储侧约束一致），
   *  对比项失效逐条剔除——死型号不再入卡成空线。
   *  2026-11-27 起不按卡配额截断（对比区无条数上限）。 */
  const sanitizeFresh = (cards: MainProduct[]): MainProduct[] =>
    cards
      .filter((c) => c.main != null && selectionValidFor(c.main, state.countryCode, state.industry))
      .map((c) => ({
        ...c,
        compares: c.compares.filter((s) => selectionValidFor(s, state.countryCode, state.industry)),
      }));

  /** 「＋ 加入当前选择」执行：整卡追加（auto 随模板带入）+ 缺失对比合并进现有卡。
   *  合并经 setCardCompares 落地——2026-11-27 起不再关闭自动匹配：新增对比登记为
   *  手动补充、与矩阵产出并存。计划见 combos.planAppend。 */
  const appendCombo = (c: StoredCombo): void => {
    const { fresh, merges } = planAppend(mains, c);
    const usable = sanitizeFresh(fresh);
    if (usable.length || merges.length) recordMainsChange(`已加入模板「${c.label}」`, mains);
    if (usable.length) actions.setMains([...mains, ...usable]);
    for (const m of merges) {
      const existing = mains.find((x) => x.id === m.cardId);
      if (!existing) continue;
      // 合并的对比项同样剔除失效条目；全失效不落地
      const adds = m.compares.filter((s) => selectionValidFor(s, state.countryCode, state.industry));
      if (adds.length) actions.setCardCompares(m.cardId, [...existing.compares, ...adds]);
    }
  };

  /** 「＋ 加入当前选择」气泡文案：与实际将发生的内容逐项对应，如实反映 */
  const appendTip = (c: StoredCombo): string => {
    const { fresh, merges } = planAppend(mains, c);
    const usable = sanitizeFresh(fresh);
    const totalAdds = merges.reduce(
      (n, m) => n + m.compares.filter((s) => selectionValidFor(s, state.countryCode, state.industry)).length,
      0,
    );
    if (!usable.length && !totalAdds) {
      if (fresh.length || merges.length) return '模板内产品在当前范围已无数据，没有可加入的内容';
      return '模板内产品对均已在当前选择中';
    }
    const parts: string[] = [];
    if (usable.length) parts.push(`新增 ${usable.length} 组`);
    if (totalAdds) parts.push(`补充 ${totalAdds} 个对比`);
    // 2026-11-27 起卡数与对比条数无上限，不再有「放不下」的说明
    return `加入当前选择：${parts.join('、')}`;
  };

  // 模板 chip 单行收纳：量出一行能放下几个 chip，放不下的收进行尾「更多」
  // 下拉。隐藏的 chip 用 visibility:hidden 保位，宽度恒可测。
  const recentRowRef = useRef<HTMLDivElement>(null);
  const [recentVisible, setRecentVisible] = useState(combos.length);
  useEffect(() => {
    const el = recentRowRef.current;
    if (!el) return;
    const recompute = (): void => {
      const avail = el.clientWidth;
      if (!avail) return;
      let acc = 0;
      let count = 0;
      for (const kid of el.children) {
        const w = (kid as HTMLElement).offsetWidth;
        const next = count === 0 ? w : acc + 6 + w;
        if (next > avail) break;
        acc = next;
        count += 1;
      }
      setRecentVisible((prev) => (prev === count ? prev : count));
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [combos]);

  const huaweiCards = mains.filter((c) => c.main != null && isHuaweiModel(c.main.modelId));

  return (
    <>
      {/* 顶栏：「模板」（显式保存的产品对/模板组，chip 可编辑）只占一行，
          放不下收进行尾「更多」下拉；右侧按钮簇 = 匹配竞品 · ＋模板 · 清空 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8, minHeight: 26, flexWrap: 'wrap' }}>
        {combos.length > 0 && (
          <>
            <span style={{ fontSize: 12, color: color.mute, flexShrink: 0 }}>模板</span>
            <div
              ref={recentRowRef}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                // 不再 flex:1 铺满整行（第一百四十四轮）：容器收缩为可见 chip 的
                // 实际宽度，「更多」才能紧贴最后一个模板 chip；放不下仍按可用空间
                // 收窄并触发下方收纳重算。隐藏 chip 绝对定位脱流（不占位、仍可
                // 测 offsetWidth），容器 relative 兜住定位基准
                flex: '0 1 auto',
                position: 'relative',
                minWidth: 0,
                maxWidth: '100%',
                overflow: 'hidden',
                whiteSpace: 'nowrap',
              }}
            >
              {combos.map((c, i) => {
                const summary = c.cards.map((x) => (x.main ? [modelNameOf(x.main.modelId), configTextOf(x.main.romram)].filter(Boolean).join(' ') : '对比产品')).join('、');
                const chip = (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`加入模板 ${c.label}`}
                    title={`把模板加入当前选择（新增不替换）：${summary}`}
                    className="lpl-pk-ghost"
                    onClick={() => appendCombo(c)}
                    onKeyDown={(e) => {
                      // chip 内嵌编辑/＋两个原生按钮，本体外壳用 span：键盘 Enter/Space 同点击。
                      // 第一百八十五轮补 guard：内层按钮持有焦点时不代答——否则
                      // Enter 会被外壳截走（preventDefault 吞掉原生点击），✎ 键盘失灵
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        appendCombo(c);
                      }
                    }}
                    style={{
                      height: 22,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '0 9px 0 10px',
                      borderRadius: radius.pill,
                      border: `1px solid ${color.hairline}`,
                      background: color.canvas,
                      fontSize: 12,
                      color: color.body,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
                    {c.label}
                    <button
                      type="button"
                      aria-label={`编辑模板 ${c.label}`}
                      title="编辑"
                      className="lpl-pk-ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(c);
                      }}
                      style={{ display: 'inline-flex', alignItems: 'center', padding: 2, color: color.mute, cursor: 'pointer' }}
                    >
                      <EditOutlined style={{ fontSize: 10 }} />
                    </button>
                    {/* 尾段「＋」= 加入当前选择（增量追加，不动已有内容）；chip 本体点击同义 */}
                    <Tooltip title={appendTip(c)} zIndex={TIP_Z}>
                      <button
                        type="button"
                        aria-label={`把模板 ${c.label} 加入当前选择`}
                        className="lpl-pk-ghost lpl-hit"
                        onClick={(e) => {
                          e.stopPropagation();
                          appendCombo(c);
                        }}
                        style={{
                          position: 'relative',
                          display: 'inline-flex',
                          alignItems: 'center',
                          marginLeft: 1,
                          paddingLeft: 6,
                          borderLeft: `1px solid ${color.hairline}`,
                          color: color.mute,
                          cursor: 'pointer',
                        }}
                      >
                        <PlusOutlined style={{ fontSize: 10 }} />
                      </button>
                    </Tooltip>
                  </span>
                );
                return (
                  <span
                    key={i}
                    style={
                      i < recentVisible
                        ? { display: 'inline-flex', flexShrink: 0 }
                        : // 收进「更多」的 chip 脱流隐藏：不占行内空间（「更多」紧贴
                          // 可见 chip），但 offsetWidth 仍可测（收纳重算依赖）
                          { position: 'absolute', visibility: 'hidden', pointerEvents: 'none', flexShrink: 0 }
                    }
                  >
                    {chip}
                  </span>
                );
              })}
            </div>
            {recentVisible < combos.length && (
              <Dropdown
                trigger={['click']}
                placement="bottomRight"
                getPopupContainer={(node) => node.closest('[data-lpl-picker-panel]') ?? document.body}
                menu={{
                  style: { maxWidth: 420 },
                  items: combos.map((c, i) => ({
                    key: String(i),
                    label: (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        {c.cards[0]?.main && <BrandDot brand={brandOfModel(c.cards[0].main.modelId)} />}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                          {c.label}
                        </span>
                        <span className="tnum" style={{ fontSize: 11, color: color.mute, flexShrink: 0 }}>
                          {c.cards.length} 组
                        </span>
                        <Tooltip title={appendTip(c)} zIndex={TIP_Z}>
                          <button
                            type="button"
                            aria-label={`把模板 ${c.label} 加入当前选择`}
                            title="加入当前选择"
                            className="lpl-pk-ghost lpl-hit"
                            onClick={(e) => {
                              e.stopPropagation();
                              appendCombo(c);
                            }}
                            style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', padding: 2, color: color.mute, cursor: 'pointer', flexShrink: 0 }}
                          >
                            <PlusOutlined style={{ fontSize: 10 }} />
                          </button>
                        </Tooltip>
                        <button
                          type="button"
                          aria-label={`编辑模板 ${c.label}`}
                          title="编辑"
                          className="lpl-pk-ghost lpl-hit"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditing(c);
                          }}
                          style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', padding: 2, color: color.mute, cursor: 'pointer', flexShrink: 0 }}
                        >
                          <EditOutlined style={{ fontSize: 10 }} />
                        </button>
                      </span>
                    ),
                    title: c.cards.map((x) => (x.main ? [modelNameOf(x.main.modelId), configTextOf(x.main.romram)].filter(Boolean).join(' ') : '对比产品')).join('、'),
                  })),
                  onClick: ({ key }) => {
                    const c = combos[Number(key)];
                    if (!c) return;
                    appendCombo(c);
                  },
                }}
              >
                <button
                  type="button"
                  aria-label="更多模板"
                  title="查看全部模板"
                  className="lpl-pk-ghost"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    height: 22,
                    // 与可见 chip 的间距一致（父行 gap 6 已提供，不加双倍）
                    padding: '0 8px',
                    borderRadius: radius.pill,
                    border: `1px solid ${color.hairline}`,
                    background: color.canvas,
                    fontSize: 11,
                    color: color.mute,
                    cursor: 'pointer',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  更多 {combos.length - recentVisible} <DownOutlined style={{ fontSize: 9 }} />
                </button>
              </Dropdown>
            )}
          </>
        )}
        {/* 顶栏右侧按钮簇（第一百三十一轮）：左→右 = 匹配竞品 · ＋模板 · 清空 */}
        <span style={{ marginLeft: 'auto', paddingLeft: 12, display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <MatchPill
            label="全部自动匹配"
            text="全部自动匹配"
            size="md"
            can={huaweiCards.length > 0}
            selected={huaweiCards.length > 0 && huaweiCards.every((c) => !!c.auto)}
            tip={
              huaweiCards.length === 0
                ? '按对标矩阵带出对比区，仅支持华为产品'
                : huaweiCards.every((c) => !!c.auto)
                  ? '已为全部华为主品组开启自动匹配竞品；点击全部关闭'
                  : '为全部华为主品组开启自动匹配竞品（对比区按对标矩阵自动带出）'
            }
            onClick={() => actions.autoMatchAll()}
          />
          {/* 仅 ≥2 组显示（第一百四十二轮追补）：单卡时与卡级「存为模板」等价，
              同屏两个模板按钮正是歧义来源；文案自带范围，不用悬停即知作用于全部 */}
          {mains.length > 1 && (
            <Tooltip title={`把下方全部 ${mains.length} 组产品对存为一个模板，之后可整组一键加入`} zIndex={TIP_Z}>
              <button
                type="button"
                aria-label={`全部存为模板（${mains.length} 组）`}
                title={`把下方全部 ${mains.length} 组产品对存为一个模板，之后可整组一键加入`}
                className="lpl-pk-ghost"
                onClick={() => openSaveDialog(mains)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 24,
                  padding: '0 10px',
                  borderRadius: radius.pill,
                  border: `1px solid ${color.hairline}`,
                  background: color.canvas,
                  fontSize: 12,
                  color: color.body,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                全部存为模板
              </button>
            </Tooltip>
          )}
          {mains.length > 0 && (
            <Popconfirm
              zIndex={POPOVER_Z}
              title="清空全部组？"
              description="将移除全部主分析产品与对比产品"
              okText="清空"
              cancelText="取消"
              okButtonProps={{ danger: true, size: 'small' }}
              cancelButtonProps={{ size: 'small' }}
              onConfirm={() => {
                recordMainsChange('已清空全部产品组', mains);
                actions.setMains([]);
              }}
            >
              <span style={{ display: 'inline-flex' }}>
                <button
                  type="button"
                  aria-label="清空选择"
                  title="清空全部主分析产品与对比产品"
                  className="lpl-pk-del"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    height: 24,
                    padding: '0 10px',
                    borderRadius: radius.pill,
                    border: `1px solid ${color.hairline}`,
                    background: color.canvas,
                    fontSize: 12,
                    color: color.mute,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <DeleteOutlined style={{ fontSize: 11 }} /> 清空选择
                </button>
              </span>
            </Popconfirm>
          )}
        </span>
      </div>

      {/* 分析对列表（左右排布） */}
      <div data-testid={showFooterAddMain ? 'compare-card-list' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: PAIR_LIST_MAX_H, overflowY: 'auto', padding: 1 }}>
        {mains.length === 0 && showFooterAddMain && (
          /* 非图位页的空态只保留一个新建产品组入口。 */
          <div
            style={{
              position: 'relative',
              flexShrink: 0,
              borderRadius: radius.card,
              border: `1px solid ${color.hairline}`,
              background: color.canvas,
              overflow: 'hidden',
            }}
          >
            <div style={{ position: 'relative', minHeight: 150, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <AddPill label="添加产品组" big onClick={onCreateGroup} />
            </div>
          </div>
        )}
        {!showFooterAddMain && mains.map((card) => (
          <SlotEditorMount
            key={card.id}
            card={card}
            hostId={card.id}
            openSaveDialog={openSaveDialog}
            onOpenSelector={onOpenSelector}
          />
        ))}
        {showFooterAddMain && visibleMains.map((card, idx) => {
          const isLast = idx === visibleMains.length - 1;
          return (
            <div
              key={card.id}
              title="点击产品组区域添加或调整产品"
              onClick={(event) => {
                const target = event.target as Element;
                if (target !== event.currentTarget && target.closest('button, [role="button"], input, select, textarea, a')) return;
                onOpenSelector(card.id);
              }}
              style={{
                position: 'relative',
                // 第一百二十八轮：一组 = 一个整框（左主品右对比，分界线隔开），
                // 主品格不再自带蓝框；overflow 裁齐两格底色
                overflow: 'hidden',
                // 第一百二十九轮：高度自适应——overflow 非 visible 的 flex 子项
                // 失去最小高度保护，列表放不下时会被压缩裁切，这里显式禁压缩
                flexShrink: 0,
                // 非图位页面的末组底边与新增按钮延长带衔接
                borderRadius: isLast && showFooterAddMain ? `${radius.card}px ${radius.card}px 0 0` : radius.card,
                border: `1px solid ${color.hairline}`,
                background: color.canvas,
              }}
            >
              {/* 组头一行（第一百四十四轮去「第 N 组」行）：「主分析产品」「对比产品」
                  标题在左，右侧按钮簇 = 匹配竞品 · 存为模板（该组）· 删组 ✕（从左到右） */}
              <div style={{ display: 'flex', alignItems: 'center', minHeight: 34, padding: '0 8px 0 12px', flexShrink: 0 }}>
                <strong style={{ fontSize: 12, color: color.body }}>产品组</strong>
                <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <SlotActions card={card} openSaveDialog={openSaveDialog} />
                  <Popconfirm
                    zIndex={POPOVER_Z}
                    title="删除该组？"
                    description="组内产品一并移除"
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true, size: 'small' }}
                    cancelButtonProps={{ size: 'small' }}
                    onConfirm={() => {
                      recordMainsChange(`已删除产品组 ${card.main ? modelNameOf(card.main.modelId) : ''}`.trim(), mains);
                      actions.setMains(mains.filter((c) => c.id !== card.id));
                    }}
                  >
                    <span style={{ display: 'inline-flex' }}>
                      <GroupDeleteX label={card.main ? `删除该组 ${modelNameOf(card.main.modelId)}` : '删除该组'} />
                    </span>
                  </Popconfirm>
                </span>
              </div>
              <div style={{ padding: '4px 10px 10px' }}>
                <div className="lpl-group-rows" style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto', maxHeight: 220 }}>
                  {[card.main, ...card.compares].filter((sel): sel is ProductSelection => sel != null).map((sel) => (
                    <ProductGroupRow key={selKey(sel)} card={card} sel={sel} onOpen={() => onOpenSelector(card.id, 'all')} />
                  ))}
                </div>
              </div>
            </div>
          );
        })}
        {/* 非图位页面：添加产品组留在最后一个组框的底边正中。 */}
        {mains.length > 0 && showFooterAddMain && (
          <div
            style={{
              marginTop: -10,
              flexShrink: 0,
              border: `1px solid ${color.hairline}`,
              borderTop: 'none',
              borderRadius: `0 0 ${radius.card}px ${radius.card}px`,
              padding: '12px 0',
              display: 'flex',
              justifyContent: 'center',
              background: color.canvas,
            }}
          >
            <Tooltip title="选择一个主关注品并添加一个产品组，可切到按产品查找" zIndex={TIP_Z}>
              <span style={{ display: 'inline-flex' }}>
                <AddPill label="添加产品组" big onClick={onCreateGroup} />
              </span>
            </Tooltip>
          </div>
        )}
      </div>

      {/* 名称弹窗：顶栏 / 卡级「＋模板」共用（恒弹；同签名预填现有名称=原位更新）。
          卸载式（dialog 为空整树不挂载）——防 antd5 + StrictMode 关闭后遮罩残留 */}
      <SaveTemplateDialog
        dialog={dialog}
        onChangeValue={(v) => setDialog((d) => (d ? { ...d, value: v } : d))}
        onOk={confirmDialog}
        onCancel={() => setDialog(null)}
      />

      {/* 模板编辑浮窗（二级层，改动即存；入口 = 模板 chip /「更多」下拉 ✎） */}
      {editing && (
        <TemplateEditorFlyout
          combo={editing}
          onPatch={(next) => patchCombo(editing, next)}
          onDelete={() => removeCombo(editing)}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
