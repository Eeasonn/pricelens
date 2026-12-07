// ============================================================
// 模板编辑浮窗（第一百三十一轮）：模板 chip /「更多」下拉 ✎ 进入的二级浮层。
// 固定定位层（zIndex 1550，高于选择浮窗面板 1500、低于内部弹层 1600/1650），
// 视觉语言与「选择产品」浮窗一致：一张产品对一个整框——主分析产品（左，
// 极浅蓝底）+ 竖分界线 + 对比产品（右）。
// 支持改模板名、逐对换主品/改配置、增删对比产品、删除整对、新增一对、
// 删除模板（轻确认）。改动即存：每次编辑立即经 onPatch 写回
// LPL3.ui.mainCombos 原位置。外点关闭（白名单 = 本浮层、选择浮窗面板、
// 各级弹层），点选择浮窗面板只关本浮层不关主浮窗。
// 第一百八十五轮（外部 UX 审计落地）：①根容器补 dialog 语义（role="dialog"
//   aria-modal + 可访问名「编辑模板」），挂载时焦点移入、关闭/卸载时经
//   captureFocusRestore 还给打开它的触发器（模板 chip 的 ✎ /「更多」下拉
//   编辑钮）——焦点回到主浮窗内，不丢到 body；②删最后一组（= 删整个模板）
//   的轻确认文案对齐「删除该模板」语义并写明模板名，非最后一组维持「删除该组」。
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Input, Popconfirm, Popover, Tooltip } from 'antd';
import { DeleteOutlined, DownOutlined, SearchOutlined, CheckOutlined, PlusOutlined, SwapOutlined } from '@ant-design/icons';
import { PANEL_EXIT_MS, prefersReducedMotion } from '../../theme/motion';
import { cascadeFrameOf, cascadePlacementOf } from './pickerBits';
import { CascadePanel, type CascadeColumnSpec, type CascadeRowItem } from '../ProductCascader';
import {
  brandOfModel,
  configTextOf,
  defaultColorSkuIds,
  modelNameOf,
  referencePriceOf,
  searchProductTree,
  type BrandNode,
  type ModelNode,
  type RomramNode,
} from '../ProductCascader';
import BrandDot, { brandLabelOf, modelNameWithoutBrand } from '../BrandMark';
import { useFilters } from '../../state/FiltersContext';
import type { MainProduct, ProductSelection } from '../../state/filtersTypes';
import { mainSwappedCardOf, newCardId, remapSelection, selKey } from '../../state/mainSelection';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk, shadow } from '../../theme/tokens';
import {
  ColorChip,
  DeleteX,
  EDITABLE_BORDER,
  GroupDeleteX,
  captureFocusRestore,
  innerLayerOpen,
  POPOVER_H,
  POPOVER_Z,
  StateTag,
  TIP_Z,
  EDITOR_Z,
  useTopEscClose,
  useTreeData,
  mainTitleOf,
} from './pickerBits';
import { G } from './pickerGeometry';
import PickerListScrollBar from './PickerListScrollBar';
import { defaultTemplateName, type StoredCombo } from './combos';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
const MAIN_TINT = '#f3f8ff';

/** 编辑浮窗内的选品上下文（main/replace-compare 选完关窗；compare 连点不关） */
type EditorPickCtx =
  | { kind: 'main'; cardId: string }
  | { kind: 'compare'; cardId: string }
  | { kind: 'replace-compare'; cardId: string; sel: ProductSelection }
  | { kind: 'new' };

const rowKey = (r: RomramNode): string => `${r.modelId}|${r.romram.replace(/\s+/g, '')}`;

// ---------------- 选品树浮窗（品牌→系列→产品→配置四列，轻量版） ----------------

/** 模板编辑用的选品树：与主浮窗的更换树同一视觉语言（无档位筛选/排序/批量动作）。
 *  main/new/replace-compare 上下文选完关窗；compare 上下文连点增删不关。 */
function PickPopover({
  ctx,
  currentKey,
  blockedKeys,
  checkedKeys,
  mainSelKey,
  initialModelId,
  onPick,
  keepOpen,
  inline,
  children,
}: {
  ctx: EditorPickCtx;
  /** 当前/被替换条目（叶行「当前」标识） */
  currentKey?: string;
  /** 不可选（他卡主品等，叶行「已选」标识并拦点） */
  blockedKeys?: Set<string>;
  /** 对比区已有（compare 上下文勾选态） */
  checkedKeys?: Set<string>;
  /** 本卡主品（compare 上下文不可与主品重复占线） */
  mainSelKey?: string;
  initialModelId?: string;
  onPick: (r: RomramNode) => void;
  keepOpen?: boolean;
  inline?: boolean;
  children: ReactNode;
}) {
  const { state } = useFilters();
  const { fullTree } = useTreeData();
  const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // Esc 与焦点在哪无关地关掉本浮层（2026-12-04 审计修复 D-26：在树里用方向键移动后按 Esc，
  // 此前外层编辑浮窗让位给它、它自己只在焦点落在触发按钮上时才接，谁都不关）。
  // 直接 setOpen(false)、不经过 onOpenChange 的「误关守卫」——Esc 是明确的关闭意图
  useTopEscClose(open, () => {
    setOpen(false);
    setSearch('');
  });
  const tree = useMemo(() => searchProductTree(fullTree, search), [fullTree, search]);
  // 固定骨架（2026-11-27，与主浮窗 LevelSwitchPopover 同口径）：外框宽 / 落位 / 四列列宽
  // 按未过滤全量树在打开时刻量一次，不随品牌 / 系列 / 型号 / 勾选 / 搜索变化；仅视口变化重算
  const [viewportW, setViewportW] = useState(() => (typeof window === 'undefined' ? 1280 : window.innerWidth));
  const frame = useMemo(
    () => cascadeFrameOf(fullTree, state.currency, { compareCtx: ctx.kind === 'compare', modelTag: false }),
    [fullTree, state.currency, ctx.kind],
  );
  // 关闭守卫（2026-11-17「点了又立马退出」同款，见 ProductPickerModal.LevelSwitchPopover）：
  // onOpenChange(false) 须有真实按下背书；无背书/触发器连点抖动（开窗 <400ms）一律否决。
  const openedAtRef = useRef(0);
  const lastDownRef = useRef<{ at: number; insideAnchor: boolean }>({ at: 0, insideAnchor: false });
  useEffect(() => {
    if (!open) return;
    const record = (e: Event): void => {
      const t = e.target instanceof Element ? e.target : null;
      lastDownRef.current = { at: Date.now(), insideAnchor: !!t && !!trigRef.current?.contains(t) };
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
  useEffect(() => {
    if (open) openedAtRef.current = Date.now();
  }, [open]);

  // 定位（2026-11-27）：打开时定位；搜索后当前路径仍有效则原样保留（各列滚动位置不动），
  // 仅当前路径失效才重定位并让各列把新选中行滚入视野（locateEpoch + 1）
  const [path, setPath] = useState<[string, string, string] | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;
  const [locateEpoch, setLocateEpoch] = useState(0);
  useEffect(() => {
    if (!open) return;
    const stillValid = !!pathRef.current && tree.some(
      (b) => b.key === pathRef.current![0]
        && b.series.some((s) => s.key === pathRef.current![1] && s.models.some((m) => m.modelId === pathRef.current![2])),
    );
    if (stillValid) return; // 当前路径仍有效：不重定位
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
  }, [open, search]);

  const brand = tree.find((b) => b.key === path?.[0]) ?? tree[0];
  const series = brand?.series.find((s) => s.key === path?.[1]) ?? brand?.series[0];
  const model = series?.models.find((m) => m.modelId === path?.[2]) ?? series?.models[0];
  const compareCtx = ctx.kind === 'compare';

  const pick = (r: RomramNode): void => {
    const k = rowKey(r);
    if (currentKey === k) return;
    if (blockedKeys?.has(k)) return;
    if (compareCtx) {
      const checked = checkedKeys?.has(k) ?? false;
      if (!checked && mainSelKey === k) return;
      // 2026-11-27 起对比区不设条数上限（原「每组对比硬上限」拦截退役，与主浮窗同口径）
    }
    onPick(r);
    if (!keepOpen) setOpen(false);
  };

  const columns: CascadeColumnSpec[] = useMemo(() => {
    if (!brand || !series) return [];
    const brandItems: CascadeRowItem[] = tree.map((b) => ({
      key: b.key,
      label: brandLabelOf(b.key),
      leading: <BrandDot brand={b.key} />,
      active: brand.key === b.key,
      onActivate: () => {
        const s = b.series[0];
        setPath([b.key, s?.key ?? '', s?.models[0]?.modelId ?? '']);
      },
      trailing: <span style={{ fontSize: 10, color: color.mute, flexShrink: 0 }}>{b.modelCount} 型号</span>,
    }));
    const seriesItems: CascadeRowItem[] = (brand?.series ?? []).map((s) => ({
      key: s.key,
      label: s.title,
      active: series?.key === s.key,
      onActivate: () => setPath([brand.key, s.key, s.models[0]?.modelId ?? '']),
      trailing: s.eol ? (
        <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: radius.pill, padding: '0 6px', lineHeight: '16px', flexShrink: 0 }}>退市</span>
      ) : undefined,
    }));
    const modelItems: CascadeRowItem[] = (series?.models ?? []).map((m: ModelNode) => ({
      key: m.modelId,
      label: m.label,
      leading: <BrandDot brand={m.brand} />,
      active: model?.modelId === m.modelId,
      onActivate: () => setPath([brand.key, series.key, m.modelId]),
      trailing: m.eol ? (
        <span style={{ fontSize: 10, color: color.mute, border: `1px solid ${color.hairline}`, borderRadius: radius.pill, padding: '0 6px', lineHeight: '16px', flexShrink: 0 }}>退市</span>
      ) : undefined,
    }));
    const romramItems: CascadeRowItem[] = (model?.romrams ?? []).map((r) => {
      const k = rowKey(r);
      if (compareCtx) {
        const checked = checkedKeys?.has(k) ?? false;
        const sameAsMain = mainSelKey === k;
        const disabled = !checked && sameAsMain;
        return {
          key: r.key,
          // 配置列标签与主浮窗同口径：无配置层级的产品写「无配置」，不留原始的「—」（2026-12-04 审计修复 D-40）
          label: configTextOf(r.romram) || '无配置',
          checkState: checked ? 'checked' : 'none',
          onCheckChange: () => {
            if (checked || !disabled) pick(r);
          },
          onLabelClick: () => pick(r),
          trailing: (
            <Tooltip
              zIndex={TIP_Z}
              title={
                sameAsMain && !checked
                  ? '主分析产品不对比自身配置'
                  : checked
                    ? '移除该对比'
                    : '加入对比区'
              }
            >
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  if (!disabled) pick(r);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  height: 20,
                  padding: '0 8px',
                  borderRadius: radius.pill,
                  fontSize: 11,
                  fontWeight: 600,
                  color: disabled ? color.mute : selectSoftInk,
                  background: selectSoft,
                  border: `1px solid ${checked ? selectAccent : 'rgba(0, 112, 243, 0.35)'}`,
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  opacity: disabled ? 0.5 : 1,
                  flexShrink: 0,
                }}
              >
                {checked ? <CheckOutlined style={{ fontSize: 11 }} /> : <PlusOutlined style={{ fontSize: 11 }} />} 对比
              </span>
            </Tooltip>
          ),
        } satisfies CascadeRowItem;
      }
      const isCurrent = currentKey === k;
      const blocked = blockedKeys?.has(k) ?? false;
      return {
        key: r.key,
        label: configTextOf(r.romram) || '无配置',
        onLabelClick: () => {
          if (!isCurrent && !blocked) pick(r);
        },
        trailing: isCurrent ? <StateTag text="当前" /> : blocked ? <StateTag text="已选" /> : undefined,
      } satisfies CascadeRowItem;
    });

    // 固定四列骨架（2026-11-27）：列宽取打开时刻按全量树冻结的 frame，不随当前路径 / 搜索 / 勾选变化
    return [
      { items: brandItems, width: frame.brand },
      { items: seriesItems, width: frame.series },
      { items: modelItems, width: frame.model },
      { items: romramItems, width: frame.romram, emptyText: '请先选择型号' },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, brand, series, model, ctx, checkedKeys, blockedKeys, mainSelKey, currentKey, frame]);

  // 浮窗宽 = 固定骨架四列宽之和 + 内边距；上限 min(视口 - 48, 1100)，超限面板内横向滚动
  const widthCap = Math.min(viewportW - 48, 1100);
  const bodyW = narrow ? Math.max(280, widthCap) : Math.max(360, Math.min(frame.total + 20, widthCap));
  // 2026-11-17 全量审视补齐（190 轮钳回/翻转修复漏掉的第二个调用点）：
  // 触发器量测 → cascadePlacementOf 落位翻转 + per-instance 类 clamp（margin 累积式，可复位）
  const trigRef = useRef<HTMLDivElement | null>(null);
  const popCls = useMemo(() => `lpl-cascade-popover-pick-${Math.floor(Math.random() * 1e9).toString(36)}`, []);
  const [trigLeft, setTrigLeft] = useState(0);
  useEffect(() => {
    if (!open) return;
    const measure = (): void => {
      const r = trigRef.current?.getBoundingClientRect();
      if (r) setTrigLeft(r.left);
      setViewportW(window.innerWidth); // 仅视口变化可重算骨架
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);
  const placement = cascadePlacementOf(trigLeft, bodyW, viewportW);
  useEffect(() => {
    if (!open) return;
    const clamp = (): void => {
      const el = document.querySelector<HTMLElement>(`.${popCls}`);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const EDGE = 24;
      const dx = r.left < EDGE ? EDGE - r.left : r.right > vw - EDGE ? vw - EDGE - r.right : 0;
      if (dx !== 0) {
        const prev = parseFloat(el.style.marginLeft || '0') || 0;
        el.style.marginLeft = `${Math.round(prev + dx)}px`;
      } else if (el.style.marginLeft) {
        el.style.marginLeft = '';
      }
    };
    clamp();
    const t = window.setTimeout(clamp, 350);
    window.addEventListener('resize', clamp);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('resize', clamp);
    };
  }, [open, bodyW, popCls]);

  return (
    <Popover
      trigger="click"
      open={open}
      zIndex={POPOVER_Z}
      destroyOnHidden
      classNames={{ root: `lpl-cascade-popover ${popCls}` }}
      onOpenChange={(o) => {
        if (!o) {
          const now = Date.now();
          const down = lastDownRef.current;
          const witnessed = down.at > 0 && now - down.at < 350;
          const spurious = !witnessed || (down.insideAnchor && now - openedAtRef.current < 400);
          if (spurious) return;
        } else {
          openedAtRef.current = Date.now();
          lastDownRef.current = { at: 0, insideAnchor: false };
        }
        setOpen(o);
        setSearch('');
      }}
      placement={placement}
      styles={{ body: { padding: 10, width: bodyW } }}
      content={
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <Input
              allowClear
              size={narrow ? 'middle' : 'small'}
              prefix={<SearchOutlined style={{ color: color.mute }} />}
              placeholder="搜索品牌 / 系列 / 型号 / 容量"
              aria-label="搜索品牌、系列、型号或容量"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ flex: 1, minWidth: 0, width: narrow ? '100%' : undefined, height: narrow ? 44 : undefined }}
            />
          </div>
          <div style={{ display: 'flex', minWidth: 0 }}>
            <CascadePanel
              columns={columns}
              fill={!narrow}
              height={POPOVER_H}
              stepped={narrow}
              levelLabels={['品牌', '系列', '型号', '配置']}
              // 2026-11-27：各列保留滚动位置，仅打开 / 当前路径失效重定位时滚到选中行
              sticky={!narrow}
              locateEpoch={locateEpoch}
            />
          </div>
        </div>
      }
    >
      <div ref={trigRef} style={{ display: inline ? 'inline-flex' : undefined, width: inline ? undefined : '100%', minWidth: 0 }}>{children}</div>
    </Popover>
  );
}

/** 模板组内联规格切换 chip */
function TemplateSpecChip({ sel, model, onChoose }: { sel: ProductSelection; model?: ModelNode; onChoose: (next: ProductSelection) => void }) {
  const [open, setOpen] = useState(false);
  useTopEscClose(open, () => setOpen(false));
  const label = configTextOf(sel.romram);
  if (!model || model.romrams.length <= 1) {
    return label ? <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.body, flexShrink: 0, whiteSpace: 'nowrap' }}>{label}</span> : null;
  }
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="bottomLeft"
      zIndex={POPOVER_Z}
      getPopupContainer={(node) => node.closest<HTMLElement>('[data-lpl-template-editor]') ?? document.body}
      styles={{ body: { padding: 4, width: 'max-content', minWidth: 120, maxWidth: 240 } }}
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
                style={{ display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 8px', border: 'none', borderRadius: radius.control, background: selected ? selectSoft : 'transparent', color: selected ? selectSoftInk : color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer' }}
              >
                <span style={{ width: 14, color: selectSoftInk }}>{selected ? <CheckOutlined aria-hidden style={{ fontSize: 11 }} /> : null}</span>
                <span style={{ whiteSpace: 'nowrap' }}>{configTextOf(option.romram) || '默认'}</span>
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

// ---------------- 现代产品组卡（与 GroupCardList 同构：主品置顶浅蓝行 + 下接竞品行） ----------------

function TemplateGroupCard({
  card,
  index,
  total,
  cards,
  templateName,
  onPatchCard,
  onDeleteCard,
}: {
  card: MainProduct;
  index: number;
  total: number;
  cards: MainProduct[];
  /** 模板名（删最后一组 = 删整个模板，确认文案要写明） */
  templateName: string;
  onPatchCard: (cardId: string, patch: (c: MainProduct) => MainProduct) => void;
  onDeleteCard: (cardId: string) => void;
}) {
  const { state } = useFilters();
  const { romramByKey, fullTree } = useTreeData();
  const nodeOf = (sel: ProductSelection): RomramNode | undefined => romramByKey.get(`${sel.modelId}|${sel.romram}`);
  const modelOf = (modelId: string): ModelNode | undefined =>
    fullTree.flatMap((b) => b.series).flatMap((s) => s.models).find((m) => m.modelId === modelId);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useTopEscClose(confirmOpen, () => setConfirmOpen(false));
  const takenMainKeys = useMemo(
    () => new Set(cards.filter((c) => c.id !== card.id && c.main).map((c) => selKey(c.main!))),
    [cards, card.id],
  );

  const buildSel = (from: ProductSelection | null, r: RomramNode): ProductSelection =>
    from ? remapSelection(from, romramByKey.get(`${from.modelId}|${from.romram}`), r) : { modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) };

  const pickInCard = (ctx: EditorPickCtx, r: RomramNode): void => {
    if (ctx.kind === 'main') {
      onPatchCard(ctx.cardId, (c) => mainSwappedCardOf(c, buildSel(c.main, r)));
      return;
    }
    if (ctx.kind === 'replace-compare') {
      onPatchCard(ctx.cardId, (c) => {
        const next = buildSel(ctx.sel, r);
        const key = selKey(next);
        if ((c.main != null && selKey(c.main) === key) || c.compares.some((x) => x !== ctx.sel && selKey(x) === key)) return c;
        return { ...c, compares: c.compares.map((x) => (x === ctx.sel ? next : x)) };
      });
      return;
    }
    if (ctx.kind === 'new') return;
    onPatchCard(ctx.cardId, (c) => {
      const exists = c.compares.find((x) => selKey(x) === rowKey(r));
      return exists
        ? { ...c, compares: c.compares.filter((x) => x !== exists) }
        : { ...c, compares: [...c.compares, buildSel(null, r)] };
    });
  };

  const main = card.main;
  const mainTitle = main ? mainTitleOf(main) : null;
  const checkedKeys = useMemo(() => new Set(card.compares.map(selKey)), [card.compares]);
  const isLastGroup = total <= 1;

  const renderProductRow = (sel: ProductSelection, isMain: boolean) => {
    const brand = brandOfModel(sel.modelId);
    const node = nodeOf(sel);
    const model = modelOf(sel.modelId);
    const titleInfo = mainTitleOf(sel);
    const price = referencePriceOf(node, state.currency);
    return (
      <div
        key={isMain ? 'main-row' : selKey(sel)}
        data-testid={isMain ? 'template-editor-main-row' : 'template-editor-comp-row'}
        style={{
          boxSizing: 'border-box',
          height: G.rowH + 2,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: `0 ${G.rowPadX}px`,
          borderRadius: G.rowRadius,
          border: `1px solid ${color.hairline}`,
          background: isMain ? MAIN_TINT : color.canvas,
          minWidth: 0,
        }}
      >
        <BrandDot brand={brand} />
        <span style={{ fontSize: 12, fontWeight: isMain ? 600 : 400, color: color.mute, flexShrink: 0 }}>{brandLabelOf(brand)}</span>
        <span
          title={titleInfo.full}
          className="lpl-ellipsis"
          style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, fontWeight: isMain ? 700 : 500, color: color.ink }}
        >
          {modelNameWithoutBrand(brand, titleInfo.model)}
        </span>
        <TemplateSpecChip
          sel={sel}
          model={model}
          onChoose={(next) => {
            if (isMain) {
              onPatchCard(card.id, (c) => ({ ...c, main: next }));
              return;
            }
            const nextKey = selKey(next);
            onPatchCard(card.id, (c) => {
              if (c.compares.some((x) => x !== sel && selKey(x) === nextKey)) return c;
              return { ...c, compares: c.compares.map((x) => (x === sel ? next : x)) };
            });
          }}
        />
        <ColorChip
          node={node}
          skuIds={sel.skuIds}
          tone={isMain ? 'strong' : 'soft'}
          currency={state.currency}
          onToggle={(skuId, next) => {
            const skuIds = next ? [...new Set([...sel.skuIds, skuId])] : sel.skuIds.filter((id) => id !== skuId);
            if (!skuIds.length) return;
            onPatchCard(card.id, (c) => (isMain
              ? (c.main ? { ...c, main: { ...c.main, skuIds } } : c)
              : { ...c, compares: c.compares.map((x) => (x === sel ? { ...x, skuIds } : x)) }));
          }}
          onReset={() => {
            if (!node) return;
            const skuIds = defaultColorSkuIds(node);
            onPatchCard(card.id, (c) => (isMain
              ? (c.main ? { ...c, main: { ...c.main, skuIds } } : c)
              : { ...c, compares: c.compares.map((x) => (x === sel ? { ...x, skuIds } : x)) }));
          }}
        />
        <span className="tnum" style={{ ...NUM, minWidth: 52, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: color.mute, whiteSpace: 'nowrap' }}>
          {price == null ? '暂无价格' : formatPrice(Math.round(price), state.currency)}
        </span>
        {!isMain && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            <PickPopover
              inline
              ctx={{ kind: 'replace-compare', cardId: card.id, sel }}
              currentKey={selKey(sel)}
              blockedKeys={new Set([...(card.main ? [selKey(card.main)] : []), ...card.compares.filter((x) => x !== sel).map(selKey)])}
              initialModelId={sel.modelId}
              onPick={(r) => pickInCard({ kind: 'replace-compare', cardId: card.id, sel }, r)}
            >
              <button
                type="button"
                aria-label={`更换对比产品 ${titleInfo.model}`}
                title={`更换对比产品 ${titleInfo.model}`}
                className="lpl-pk-ghost"
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, borderRadius: radius.control, border: `1px solid ${color.hairline}`, background: color.canvas, color: color.mute, cursor: 'pointer', padding: 0 }}
              >
                <SwapOutlined style={{ fontSize: 10 }} />
              </button>
            </PickPopover>
            <DeleteX
              label={`移除对比 ${titleInfo.model} ${sel.romram}`}
              size={10}
              onClick={() => onPatchCard(card.id, (c) => ({ ...c, compares: c.compares.filter((x) => x !== sel) }))}
            />
          </span>
        )}
      </div>
    );
  };

  return (
    <section
      data-testid="template-editor-group-card"
      style={{
        flexShrink: 0,
        borderRadius: G.cardRadius,
        border: `1px solid ${color.hairline}`,
        background: color.canvas,
        padding: G.cardInset,
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
      }}
    >
      {/* 卡顶工具条：组序号 · 款数 · 换主品 · + 竞品 · 删组 */}
      <div style={{ height: 26, display: 'flex', alignItems: 'center', gap: 6, padding: '0 4px' }}>
        <span className="tnum" style={{ ...NUM, fontSize: 11, fontWeight: 600, color: color.body }}>
          {total > 1 ? `组 ${index + 1}` : '产品组'}
        </span>
        <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>
          {(main ? 1 : 0) + card.compares.length} 款
        </span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <PickPopover
            inline
            ctx={{ kind: 'main', cardId: card.id }}
            currentKey={main ? selKey(main) : undefined}
            blockedKeys={takenMainKeys}
            initialModelId={main?.modelId}
            onPick={(r) => pickInCard({ kind: 'main', cardId: card.id }, r)}
          >
            <button
              type="button"
              aria-label={mainTitle ? `更换主分析产品 ${mainTitle.model}` : '选择主分析产品'}
              className="lpl-pk-ghost"
              style={{ height: 22, padding: '0 8px', borderRadius: radius.control, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, color: color.body, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
            >
              <SwapOutlined style={{ fontSize: 10, color: color.mute }} /> {main ? '换主品' : '选主品'}
            </button>
          </PickPopover>
          <PickPopover
            inline
            ctx={{ kind: 'compare', cardId: card.id }}
            checkedKeys={checkedKeys}
            mainSelKey={main ? selKey(main) : undefined}
            initialModelId={main?.modelId}
            keepOpen
            onPick={(r) => pickInCard({ kind: 'compare', cardId: card.id }, r)}
          >
            <button
              type="button"
              aria-label="添加对比产品"
              className="lpl-pk-ghost"
              style={{ height: 22, padding: '0 8px', borderRadius: radius.control, border: `1px solid ${color.hairline}`, background: color.canvas, font: 'inherit', fontSize: 11, color: color.body, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}
            >
              <PlusOutlined style={{ fontSize: 10, color: color.mute }} /> 竞品
            </button>
          </PickPopover>
          <Popconfirm
            zIndex={POPOVER_Z}
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title={isLastGroup ? '删除该模板？' : '删除该组？'}
            description={
              isLastGroup
                ? `将删除整个模板「${templateName}」，删除后不可恢复`
                : '组内对比产品一并移除'
            }
            okText={isLastGroup ? '删除模板' : '删除'}
            cancelText="取消"
            okButtonProps={{ danger: true, size: 'small' }}
            cancelButtonProps={{ size: 'small' }}
            onConfirm={() => onDeleteCard(card.id)}
          >
            <span style={{ display: 'inline-flex' }}>
              <GroupDeleteX
                label={
                  isLastGroup
                    ? `删除模板 ${templateName}`
                    : main
                      ? `删除该组 ${mainTitle?.model ?? ''}`
                      : '删除该组'
                }
              />
            </span>
          </Popconfirm>
        </span>
      </div>

      {/* 主品行 */}
      {main ? renderProductRow(main, true) : (
        <PickPopover
          ctx={{ kind: 'main', cardId: card.id }}
          blockedKeys={takenMainKeys}
          onPick={(r) => pickInCard({ kind: 'main', cardId: card.id }, r)}
        >
          <button
            type="button"
            aria-label="选择主分析产品"
            className="lpl-pk-ghost"
            style={{ width: '100%', height: G.rowH + 2, borderRadius: G.rowRadius, border: `1px dashed ${color.hairlineStrong}`, background: MAIN_TINT, color: selectSoftInk, font: 'inherit', fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
          >
            <PlusOutlined style={{ fontSize: 10 }} /> 选择主分析产品
          </button>
        </PickPopover>
      )}

      {/* 对比行 */}
      {card.compares.length > 0 ? (
        card.compares.map((sel) => renderProductRow(sel, false))
      ) : (
        <PickPopover
          ctx={{ kind: 'compare', cardId: card.id }}
          checkedKeys={checkedKeys}
          mainSelKey={main ? selKey(main) : undefined}
          initialModelId={main?.modelId}
          keepOpen
          onPick={(r) => pickInCard({ kind: 'compare', cardId: card.id }, r)}
        >
          <button
            type="button"
            aria-label="添加对比产品"
            className="lpl-pk-ghost"
            style={{ width: '100%', height: G.rowH, borderRadius: G.rowRadius, border: `1px dashed ${color.hairline}`, background: color.canvasSoft, color: color.mute, font: 'inherit', fontSize: 11, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
          >
            <PlusOutlined style={{ fontSize: 10 }} /> 添加对比产品
          </button>
        </PickPopover>
      )}
    </section>
  );
}

// ---------------- 模板编辑浮窗（固定定位二级层，现代版式） ----------------

export default function TemplateEditorFlyout({
  combo,
  isDupName,
  onPatch,
  onDelete,
  onApply,
  onClose,
}: {
  combo: StoredCombo;
  /** 名字是否与同一产业里别的模板相同（2026-12-04 审计修复 D-27：同一产业内模板名唯一） */
  isDupName: (label: string) => boolean;
  /** 改动即存：写回模板原位置 */
  onPatch: (next: StoredCombo) => void;
  onDelete: () => void;
  onApply?: (combo: StoredCombo) => void;
  onClose: () => void;
}) {
  // 模板名受控输入：每次击键实时写入（空名不写；失焦/回车空值回默认名）
  const [name, setName] = useState(combo.label);
  // 第一百九十轮（外部 UX 审计落地）：退场动画——Esc/外点/关闭钮先进入
  // closing 态播 140ms 淡出（lpl-fade-out-o），播完才回调 onClose 让父级卸载；
  // 入场 lpl-fade-in-o 与退场对称。开启减少动态效果时等待归零（瞬时卸载）。
  const [closing, setClosing] = useState(false);
  /** 顶栏「删除模板」的确认气泡：受控 + Esc 关闭（审计 D-26，同产品对卡的删除确认） */
  const [delConfirmOpen, setDelConfirmOpen] = useState(false);
  useTopEscClose(delConfirmOpen, () => setDelConfirmOpen(false));
  const requestClose = useCallback((): void => setClosing(true), []);
  useEffect(() => {
    if (!closing) return;
    const t = window.setTimeout(onClose, prefersReducedMotion() ? 0 : PANEL_EXIT_MS);
    return () => window.clearTimeout(t);
  }, [closing, onClose]);
  // combo 引用变化 = 外部切换了编辑目标（非本浮窗产出的改动）→ 名称跟随复位
  const lastProduced = useRef<StoredCombo | null>(null);
  useEffect(() => {
    if (combo !== lastProduced.current) {
      lastProduced.current = null;
      setName(combo.label);
    }
  }, [combo]);

  const patch = (next: StoredCombo): void => {
    lastProduced.current = next;
    onPatch(next);
  };

  // 2026-12-04 审计修复 D-27：改成的名字与别的模板重名 → 不写入，输入框标红并在下方提示；
  // 失焦 / 回车时仍重名 → 退回原名（与「存为模板」弹窗的重名拦截是同一条规则）
  const trimmedName = name.trim();
  const dupName = trimmedName !== '' && isDupName(trimmedName);
  const changeName = (v: string): void => {
    setName(v);
    if (v.trim() && !isDupName(v.trim())) patch({ ...combo, label: v.trim() });
  };
  const commitName = (): void => {
    // 清空后回默认名；默认名也与别的模板重名 → 同样退回原名（不写入重名）
    if (dupName || (!trimmedName && isDupName(defaultTemplateName(combo.cards)))) {
      setName(combo.label);
      return;
    }
    if (trimmedName) return;
    const d = defaultTemplateName(combo.cards);
    setName(d);
    patch({ ...combo, label: d });
  };

  // 外点关闭：本浮层与各级弹层内点击不关；点选择浮窗主面板 = 只关本浮层
  // （主浮窗自己的白名单放行本浮层，不会被连带关闭）
  useEffect(() => {
    const onDoc = (e: MouseEvent): void => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (t.closest('[data-lpl-template-editor]')) return;
      if (t.closest('.ant-popover')) return;
      if (t.closest('.ant-popconfirm')) return;
      if (t.closest('.ant-dropdown')) return;
      if (t.closest('.ant-modal') || t.closest('.ant-modal-mask')) return;
      requestClose();
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [requestClose]);

  // Esc 关闭：内层弹层（树/颜色浮层、轻确认）可见时先让内层处理，本次只让
  // 内层收起；主浮窗的 Esc 监听对本浮层让位（[data-lpl-template-editor] 在场）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (innerLayerOpen()) return;
      requestClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [requestClose]);

  const patchCard = (cardId: string, f: (c: MainProduct) => MainProduct): void => {
    patch({ ...combo, cards: combo.cards.map((c) => (c.id === cardId ? f(c) : c)) });
  };

  const deleteCard = (cardId: string): void => {
    if (combo.cards.length <= 1) {
      onDelete(); // 最后一对删掉 = 模板删除
      return;
    }
    patch({ ...combo, cards: combo.cards.filter((c) => c.id !== cardId) });
  };

  const takenMainKeys = useMemo(
    () => new Set(combo.cards.filter((c) => c.main).map((c) => selKey(c.main!))),
    [combo.cards],
  );

  // 焦点管理（第一百八十五轮）：挂载时记下打开它的触发器（模板 chip 的 ✎ /
  // 「更多」下拉编辑钮）并把焦点移入浮窗容器，关闭/卸载时归还——焦点回到
  // 主浮窗内的触发器上，不丢到 body。触发器已随主浮窗一并卸载时
  // （isConnected 为假）跳过，由主浮窗自己的归还逻辑把焦点还给页内按钮。
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const restore = captureFocusRestore();
    rootRef.current?.focus();
    return restore;
  }, []);

  const addPair = (r: RomramNode): void => {
    // 2026-11-27 起模板卡数不设上限（原「最多 8 组」拦截退役）
    patch({
      ...combo,
      cards: [...combo.cards, { id: newCardId(), main: { modelId: r.modelId, romram: r.romram, skuIds: defaultColorSkuIds(r) }, compares: [] }],
    });
  };

  return createPortal(
    <div
      ref={rootRef}
      data-lpl-template-editor
      className={closing ? 'lpl-fade-out-o' : 'lpl-fade-in-o'}
      role="dialog"
      aria-modal="true"
      aria-label="编辑模板"
      tabIndex={-1}
      style={{
        position: 'fixed',
        top: 64,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: EDITOR_Z,
        width: 'min(620px, calc(100vw - 48px))',
        maxHeight: 'calc(100vh - 96px)',
        display: 'flex',
        flexDirection: 'column',
        background: color.canvas,
        borderRadius: radius.modal,
        border: `1px solid ${color.hairline}`,
        boxShadow: shadow.l5,
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      {/* 顶栏：模板名（可改）· 组数 · 删除模板 · 关闭 */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: `10px 12px ${dupName ? 24 : 10}px 16px`, borderBottom: `1px solid ${color.hairline}`, flexShrink: 0 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: color.ink, flexShrink: 0 }}>编辑模板</span>
        <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0, maxWidth: '100%' }}>
          <Input
            size="small"
            value={name}
            maxLength={40}
            aria-label="模板名称"
            status={dupName ? 'error' : undefined}
            onChange={(e) => changeName(e.target.value)}
            onBlur={commitName}
            onPressEnter={commitName}
            style={{ width: 220, maxWidth: '100%' }}
          />
          {dupName && (
            <span
              role="alert"
              style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, fontSize: 11, lineHeight: '14px', color: color.error, whiteSpace: 'nowrap' }}
            >
              已有同名模板「{trimmedName}」
            </span>
          )}
        </span>
        <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute, background: color.canvasSoft2, padding: '1px 7px', borderRadius: radius.pill, flexShrink: 0 }}>
          {combo.cards.length} 组
        </span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Popconfirm
            zIndex={POPOVER_Z}
            open={delConfirmOpen}
            onOpenChange={setDelConfirmOpen}
            title="删除该模板？"
            description="删除后不可恢复"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true, size: 'small' }}
            cancelButtonProps={{ size: 'small' }}
            onConfirm={onDelete}
          >
            <span style={{ display: 'inline-flex' }}>
              <button
                type="button"
                data-testid="template-editor-delete"
                aria-label="删除模板"
                title="删除模板"
                className="lpl-pk-del"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 24,
                  padding: '0 10px',
                  borderRadius: radius.control,
                  border: `1px solid ${color.hairline}`,
                  background: color.canvas,
                  font: 'inherit',
                  fontSize: 12,
                  color: color.error,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <DeleteOutlined style={{ fontSize: 11 }} /> 删除模板
              </button>
            </span>
          </Popconfirm>
          <DeleteX label="关闭" size={12} onClick={requestClose} />
        </span>
      </div>

      {/* 产品组卡片区（与选品面板同款堆叠卡与滚动条） */}
      <div style={{ padding: '12px 16px', flex: '1 1 auto', minHeight: 0, display: 'flex' }}>
        <div className="lpl-vbar-row" style={{ flex: '1 1 auto', minWidth: 0 }}>
          <div
            ref={listRef}
            className="lpl-tier-scroll lpl-picker-list"
            style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 'min(440px, calc(100vh - 230px))', overflowY: 'auto', padding: 1 }}
          >
            {combo.cards.length === 0 ? (
              <div
                style={{
                  flexShrink: 0,
                  borderRadius: radius.card,
                  border: `1px dashed ${color.hairlineStrong}`,
                  background: color.canvasSoft,
                  minHeight: 112,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 12,
                  color: color.mute,
                }}
              >
                模板暂无内容，可在下方新增产品组
              </div>
            ) : (
              combo.cards.map((card, i) => (
                <TemplateGroupCard
                  key={card.id}
                  card={card}
                  index={i}
                  total={combo.cards.length}
                  cards={combo.cards}
                  templateName={combo.label}
                  onPatchCard={patchCard}
                  onDeleteCard={deleteCard}
                />
              ))
            )}
          </div>
          <PickerListScrollBar listRef={listRef} />
        </div>
      </div>

      {/* 底栏：+ 新增产品组 · 应用到当前 · 完成 */}
      <div style={{ boxSizing: 'border-box', height: 48, padding: '0 16px', borderTop: `1px solid ${color.hairline}`, display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
        <PickPopover
          inline
          ctx={{ kind: 'new' }}
          blockedKeys={takenMainKeys}
          onPick={addPair}
        >
          <button
            type="button"
            data-testid="template-editor-add-group"
            className="lpl-pk-ghost lpl-pk-add"
            style={{ height: 28, padding: '0 12px', borderRadius: radius.control, border: `1px solid ${color.hairline}`, background: MAIN_TINT, color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}
          >
            <PlusOutlined style={{ fontSize: 11 }} /> 新增产品组
          </button>
        </PickPopover>
        <span style={{ flex: 1 }} />
        {onApply && combo.cards.length > 0 && (
          <button
            type="button"
            data-testid="template-editor-apply"
            className="lpl-pk-ghost"
            onClick={() => {
              onApply(combo);
              requestClose();
            }}
            style={{ height: 28, padding: '0 12px', borderRadius: radius.control, border: `1px solid ${color.hairline}`, background: color.canvas, color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            应用到当前
          </button>
        )}
        <button
          type="button"
          data-testid="template-editor-done"
          className="lpl-pk-primary"
          onClick={requestClose}
          style={{ height: 28, padding: '0 14px', borderRadius: radius.control, border: `1px solid ${color.ink}`, background: color.ink, color: color.onPrimary, font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}
        >
          完成
        </button>
      </div>
    </div>,
    document.body,
  );
}
