// ============================================================
// 按档位看板（2026-12-01 Figma 方案 A v3 F4-1 ~ F4-9 / R2 / R3）：品牌分列 × 档位分行。
// 内容区 768 = 3 张等宽列卡（250）+ 2 × 8：第 1 列主关注品品牌（浅蓝底、栏头可切品牌、单选），
// 后 2 列竞品品牌（多选、工具行右槽翻页）。档位由高到低、跨列对齐，短列空行补齐；
// 一行一个型号：勾选 → 名称（弹性）→ 配置 chip（只在已选行出现，可切换）→ 价格（11 号 mute 右对齐）。
// 看板上不画推荐框、不做跟随动效——「推荐什么、为什么」全部交给推荐浮框（RecommendPopover）。
// 2026-12-01 深夜 Eason：竞品左右切换要有动画、支持触控板横滚——主关注品列固定在最左，竞品列放进一条横向滚动轨
// （全部竞品品牌都在轨上，一屏两列）：翻页按钮平滑滚动两列，触控板 / 横向滚轮直接滚；栏头轨与看板体轨同步 scrollLeft。
// 2026-12-02 Eason 第五轮：档位分界线跨列对齐（统一档位序列 + 每段取各列最大行数，少的留空）；栏头删说明性用语；
// 多选模式左右互换（选品区左窄、小框右大）。
// 2026-12-01 深夜第四轮 Eason：①档位标签加回来（每段一行 18 高的紧凑小标，非首段上方 hairline 分段线；不补位）；
// ②栏头与列体之间不留缝（各画三边）；③多选模式 = 左侧已勾主品小框列 + 右侧主品列。
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Checkbox, Popover, Tooltip } from 'antd';
import { CheckOutlined, CloseOutlined, DownOutlined, MinusOutlined } from '@ant-design/icons';
import { dimProduct } from '../../data';
import type { Industry, PlatformQuery } from '../../dataModel/types';
import type { GroupPriceEntry } from '../../dataModel/tierPrice';
import { tierBandsOf } from '../../dataModel/aggregate';
import { groupsFromBenchmark, useConfigVersion } from '../../state/benchmark';
import { color, font, formatPrice, radius, selectAccent, selectSoft, selectSoftInk } from '../../theme/tokens';
import BrandDot, { brandLabelOf, fullModelName, modelNameWithoutBrand } from '../BrandMark';
import { brandOfModel, compareRomram, configTextOf, modelNameOf, ownBrand, productHasDataInCountry, searchProductTree, type BrandNode, type ModelNode } from '../ProductCascader/tree';
import { EDITABLE_BORDER, POPOVER_Z, useTopEscClose } from './pickerBits';
import { startConfigOf, type BoardConfig, type BoardModel } from './tierBoard';
import { primaryRomramOf } from './freeSelection';
import type { Draft } from './recommend';
import { isHuaweiModel, selKey } from '../../state/mainSelection';
import type { ProductSelection } from '../../state/filtersTypes';
import { G } from './pickerGeometry';
import { prefersReducedMotion } from '../../theme/motion';
import { displayNameOf } from './displayName';
import PickerListScrollBar from './PickerListScrollBar';
import SplitScrollBar from '../../chart/PriceTrend/SplitScrollBar';

const NUM = { fontFamily: font.family, fontVariantNumeric: 'tabular-nums' } as const;
export const COMP_PAGE_SIZE = G.tierCols - 1; // 竞品每页 2 列（主列固定占第 3 列）
/** 左侧固定档位轴列宽（2026-12-10 Eason：收窄档位列、去掉数量、区间按 ~ 换行显示，把横向宽度让给品牌列） */
const AXIS_W = 62;

/** 档位区间紧凑换行文本（如 300~400 → 300~ / 400；暂无现价 → 暂无 / 现价；600+ 保持单行） */
function axisBandLines(label: string): [string, string?] {
  const tilde = label.indexOf('~');
  if (tilde > 0 && tilde < label.length - 1) {
    return [`${label.slice(0, tilde + 1)}`, label.slice(tilde + 1)];
  }
  if (label === '暂无现价') return ['暂无', '现价'];
  return [label];
}

/** 该产业全部「型号 × 配置」看板行（现价 / 落档取自 currentPricesByGroup），按型号归组 */
export function boardModelsOf(byGroup: ReadonlyMap<string, GroupPriceEntry>, countryCode: string, industry: Industry): BoardModel[] {
  const byModel = new Map<string, Map<string, BoardConfig>>();
  for (const entry of byGroup.values()) {
    const key = selKey(entry.sel);
    const cfg: BoardConfig = {
      sel: entry.sel, selKey: key, usd: entry.price.usd, local: entry.price.local, period: entry.price.period,
      points: entry.price.points, dropped: entry.price.dropped.map((p) => p.usd), band: entry.tier,
    };
    const configs = byModel.get(entry.sel.modelId) ?? new Map<string, BoardConfig>();
    if (!configs.has(key)) configs.set(key, cfg);
    byModel.set(entry.sel.modelId, configs);
  }
  const out: BoardModel[] = [];
  for (const [modelId, cfgMap] of byModel) {
    if (!dimProduct.some((p) => p.model_id === modelId && p.industry === industry && productHasDataInCountry(p, countryCode))) continue;
    const configs = [...cfgMap.values()].sort((a, b) => compareRomram(a.sel.romram, b.sel.romram));
    const start = startConfigOf(configs);
    out.push({
      modelId, brand: brandOfModel(modelId), name: modelNameOf(modelId), configs,
      entryKey: start.selKey, startBand: start.usd != null ? start.band : null, startUsd: start.usd,
    });
  }
  return out;
}

export interface BoardRow {
  model: BoardModel;
  /** 显示配置 = 首个已选配置，否则最低价配置 */
  shown: BoardConfig;
  /** 本型号在当前草稿中已选的全部配置（2026-12-10 支持同型号多规格同时勾选） */
  selectedConfigs: BoardConfig[];
  selected: boolean;
  isMain: boolean;
}

function bandRank(industry: Industry, band: string | null): number {
  if (band == null) return 1000;
  const idx = tierBandsOf(industry).findIndex((b) => b.code === band);
  return idx >= 0 ? idx : 999;
}


/** 一列：品牌 + 档位分段（高 → 低，无现价段最后） */
export interface BoardCol {
  brand: string;
  main: boolean;
  sections: { band: string | null; rows: BoardRow[] }[];
  count: number;
  selectedCount: number;
}

/** 组装三列（纯函数）：位置与档位固定按默认最低规格（startUsd / startBand），切规格只就地更新展示配置与价格 */
export function buildTierBoard(
  models: readonly BoardModel[],
  brands: readonly string[],
  draft: Draft,
  industry: Industry,
  sort: 'price' | 'name',
  allowed: ReadonlyMap<string, ReadonlySet<string>> | null,
): BoardCol[] {
  const allDraftItems = [draft.main, ...draft.comps].filter((x): x is ProductSelection => x != null);
  const pick = (m: BoardModel): { chosenList: ProductSelection[]; isMain: boolean } => {
    const matched = allDraftItems.filter((x) => x.modelId === m.modelId);
    const isMain = Boolean(draft.main && draft.main.modelId === m.modelId);
    return { chosenList: matched, isMain };
  };
  return brands.map((brand, i) => {
    const list = models.filter((m) => m.brand === brand).map((m) => {
      const { chosenList, isMain } = pick(m);
      const chosenKeys = new Set(chosenList.map(selKey));
      const selectedConfigs = m.configs.filter((c) => chosenKeys.has(c.selKey));
      const shown = selectedConfigs[0] ?? startConfigOf(m.configs);
      return { model: m, shown, selectedConfigs, selected: selectedConfigs.length > 0, isMain };
    }).filter((row) => {
      if (row.selected) return true;
      if (!allowed) return true;
      const ok = allowed.get(row.model.modelId);
      return !!ok && (ok.size === 0 || row.model.configs.some((c) => ok.has(c.selKey)));
    });
    const byName = (a: BoardRow, b: BoardRow): number => a.model.name.localeCompare(b.model.name, undefined, { numeric: true }) || a.model.modelId.localeCompare(b.model.modelId);
    const byPrice = (a: BoardRow, b: BoardRow): number => {
      const pa = a.model.startUsd;
      const pb = b.model.startUsd;
      if (pa == null && pb == null) return byName(a, b);
      if (pa == null) return 1;
      if (pb == null) return -1;
      return pb - pa || byName(a, b);
    };
    const sorted = [...list].sort(sort === 'name' ? (a, b) => byName(b, a) : byPrice);
    const byBand = new Map<string | null, BoardRow[]>();
    for (const row of sorted) {
      const band = row.model.startBand;
      const arr = byBand.get(band);
      if (arr) arr.push(row);
      else byBand.set(band, [row]);
    }
    const sections = [...byBand.entries()]
      .sort((a, b) => bandRank(industry, b[0]) - bandRank(industry, a[0]))
      .map(([band, rows]) => ({ band, rows }));
    return { brand, main: i === 0, sections, count: list.length, selectedCount: list.filter((r) => r.selected).length };
  });
}

/** 按档位展示粒度：按型号（默认清爽，1 型号 1 行）| 按配置（精准跨档，每个配置按真实价格落档） */
export type TierGranularity = 'model' | 'config';

export interface ConfigBoardRow {
  model: BoardModel;
  config: BoardConfig;
  selected: boolean;
  isMain: boolean;
}

export interface ConfigBoardCol {
  brand: string;
  main: boolean;
  sections: { band: string | null; rows: ConfigBoardRow[] }[];
  count: number;
  selectedCount: number;
}

/** 组装按配置展开列（纯函数）：每个「型号 × 配置」独立成行并严格按自身现价落入对应档位 */
export function buildTierBoardByConfig(
  models: readonly BoardModel[],
  brands: readonly string[],
  draft: Draft,
  industry: Industry,
  sort: 'price' | 'name',
  allowed: ReadonlyMap<string, ReadonlySet<string>> | null,
): ConfigBoardCol[] {
  const allDraftItems = [draft.main, ...draft.comps].filter((x): x is ProductSelection => x != null);
  const draftKeySet = new Set(allDraftItems.map(selKey));
  const mainKey = draft.main ? selKey(draft.main) : null;
  return brands.map((brand, i) => {
    const list: ConfigBoardRow[] = [];
    for (const m of models) {
      if (m.brand !== brand) continue;
      for (const cfg of m.configs) {
        const selected = draftKeySet.has(cfg.selKey);
        if (!selected && allowed) {
          const ok = allowed.get(m.modelId);
          if (!ok || (ok.size > 0 && !ok.has(cfg.selKey))) continue;
        }
        list.push({
          model: m,
          config: cfg,
          selected,
          isMain: mainKey === cfg.selKey,
        });
      }
    }
    const byName = (a: ConfigBoardRow, b: ConfigBoardRow): number =>
      a.model.name.localeCompare(b.model.name, undefined, { numeric: true })
      || compareRomram(a.config.sel.romram, b.config.sel.romram)
      || a.model.modelId.localeCompare(b.model.modelId);
    const byPrice = (a: ConfigBoardRow, b: ConfigBoardRow): number => {
      const pa = a.config.usd;
      const pb = b.config.usd;
      if (pa == null && pb == null) return byName(a, b);
      if (pa == null) return 1;
      if (pb == null) return -1;
      return pb - pa || byName(a, b);
    };
    const sorted = [...list].sort(sort === 'name' ? (a, b) => byName(b, a) : byPrice);
    const byBand = new Map<string | null, ConfigBoardRow[]>();
    for (const row of sorted) {
      const band = row.config.usd != null ? row.config.band : null;
      const arr = byBand.get(band);
      if (arr) arr.push(row);
      else byBand.set(band, [row]);
    }
    const sections = [...byBand.entries()]
      .sort((a, b) => bandRank(industry, b[0]) - bandRank(industry, a[0]))
      .map(([band, rows]) => ({ band, rows }));
    return {
      brand,
      main: i === 0,
      sections,
      count: list.length,
      selectedCount: list.filter((r) => r.selected).length,
    };
  });
}

/** 三列共用的档位序列（高 → 低，无现价最后）：任一列出现的档位都占一段，保证跨列对齐 */
export function bandsOf(cols: readonly { sections: { band: string | null }[] }[], industry: Industry): string[] {
  const bands = new Set<string>();
  for (const col of cols) for (const s of col.sections) bands.add(s.band ?? '');
  return [...bands].sort((a, b) => bandRank(industry, b || null) - bandRank(industry, a || null));
}

/** 配置多选器（2026-12-14 方案 2A）：
 *  - 未选多配置行展示「N档 ▾」；已选 1 档展示「规格 +」；已选 ≥2 档展示「N档 +」（点击打开纯复选框多选浮层）；
 *  - 浮层顶部首行左对齐三态「全选」复选框（与下方各配置左缘对齐，无「仅主力」按钮）；
 *  - 跨档高配在浮层内标注实际所属档位徽标。 */
function ConfigChip({
  model,
  shown,
  selectedConfigs,
  currency,
  selected,
  testId,
  bandLabelMap,
  matrixSelKeys: _matrixSelKeys,
  open,
  onOpenChange,
  onToggleConfig,
  onToggleAllConfigs,
}: {
  model: BoardModel;
  shown: BoardConfig;
  selectedConfigs: readonly BoardConfig[];
  currency: 'usd' | 'local';
  selected: boolean;
  testId: string;
  bandLabelMap: ReadonlyMap<string, string>;
  matrixSelKeys?: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onToggleConfig: (config: BoardConfig) => void;
  onToggleAllConfigs: (configs: readonly BoardConfig[], selectAll: boolean) => void;
}): ReactNode {
  void _matrixSelKeys;
  const listRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  useTopEscClose(open, () => onOpenChange(false));
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    let active = true;
    let attached = false;
    let baseTop = 0;
    let baseLeft = 0;
    const onScroll = (e: Event): void => {
      const t = e.target;
      if (t instanceof Node && listRef.current?.contains(t)) return;
      const rect = btnRef.current?.getBoundingClientRect();
      if (rect && Math.abs(rect.top - baseTop) < 2 && Math.abs(rect.left - baseLeft) < 2) return;
      onOpenChange(false);
    };
    // 等浏览器在本帧冲完点击/聚焦产生的 scroll 事件后再挂监听，避免刚点开就误关
    const raf = window.requestAnimationFrame(() => {
      if (!active) return;
      const rect = btnRef.current?.getBoundingClientRect();
      baseTop = rect?.top ?? 0;
      baseLeft = rect?.left ?? 0;
      window.addEventListener('scroll', onScroll, { capture: true, passive: true });
      attached = true;
    });
    return () => {
      active = false;
      window.cancelAnimationFrame(raf);
      if (attached) window.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [open, onOpenChange]);
  const selectedKeySet = new Set(selectedConfigs.map((c) => c.selKey));
  const selectedText = selectedConfigs.length > 0
    ? selectedConfigs.map((c) => configTextOf(c.sel.romram) || '标准版').join('、')
    : (configTextOf(shown.sel.romram) || '标准版');
  const multiSelectedCount = selectedConfigs.length;
  const options = [...model.configs.filter((c) => c.usd != null), ...model.configs.filter((c) => c.usd == null)];
  const selectableOpts = options.filter((c) => c.usd != null);
  const selectedSelectableCount = selectableOpts.filter((c) => selectedKeySet.has(c.selKey)).length;
  const allSelectableChecked = selectableOpts.length > 0 && selectedSelectableCount === selectableOpts.length;
  const partialSelectable = selectedSelectableCount > 0 && selectedSelectableCount < selectableOpts.length;
  const singleCrossTier = multiSelectedCount === 1 && selectedConfigs[0].band != null && selectedConfigs[0].band !== model.startBand;
  const bandShortText = (band: string | null): string => {
    if (!band) return '';
    return bandLabelMap.get(band) ?? band;
  };
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={onOpenChange}
      placement="bottomLeft"
      arrow={false}
      destroyOnHidden
      zIndex={POPOVER_Z}
      getPopupContainer={() => document.body}
      styles={{ body: { padding: 5, width: 'max-content', minWidth: 204, maxWidth: 340 } }}
      content={(
        <div
          ref={listRef}
          onClick={(e) => e.stopPropagation()}
          style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
        >
          {/* 顶部第一行：左对齐三态「全选」复选框，与下方各配置复选框左缘垂直对齐 */}
          {selectableOpts.length > 0 && (
            <>
              <button
                type="button"
                data-testid="tier-board-config-select-all"
                aria-label={`全选 ${model.name} 全部配置`}
                aria-pressed={allSelectableChecked}
                className="lpl-pk-ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  if (allSelectableChecked) {
                    onToggleAllConfigs(selectedConfigs, false);
                  } else {
                    const missing = selectableOpts.filter((c) => !selectedKeySet.has(c.selKey));
                    onToggleAllConfigs(missing, true);
                  }
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  height: 27,
                  padding: '0 7px',
                  border: 'none',
                  borderRadius: radius.control,
                  background: 'transparent',
                  color: allSelectableChecked ? selectSoftInk : color.ink,
                  font: 'inherit',
                  fontSize: 12,
                  fontWeight: 600,
                  textAlign: 'left',
                  cursor: 'pointer',
                  width: '100%',
                  boxSizing: 'border-box',
                }}
              >
                <span
                  aria-hidden
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: 3.5,
                    border: `1px solid ${allSelectableChecked || partialSelectable ? selectAccent : color.hairlineStrong}`,
                    background: allSelectableChecked ? selectAccent : partialSelectable ? selectSoft : color.canvas,
                    color: allSelectableChecked ? color.onPrimary : selectAccent,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    fontSize: 9,
                  }}
                >
                  {allSelectableChecked ? <CheckOutlined /> : partialSelectable ? <MinusOutlined /> : null}
                </span>
                <span>全选</span>
                <span className="tnum" style={{ ...NUM, marginLeft: 'auto', fontSize: 11, fontWeight: 500, color: color.mute }}>
                  {selectedSelectableCount}/{selectableOpts.length}
                </span>
              </button>
              <div style={{ height: 1, background: color.hairline, margin: '1px 4px 2px' }} />
            </>
          )}
          <div
            role="listbox"
            aria-multiselectable="true"
            aria-label={`${model.name} 的配置（可多选）`}
            style={{ display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 240, overflowY: 'auto' }}
          >
            {options.map((config) => {
              const checkedOpt = selectedKeySet.has(config.selKey);
              const isCross = config.usd != null && config.band != null && config.band !== model.startBand;
              return (
                <button
                  key={config.selKey}
                  type="button"
                  role="option"
                  aria-selected={checkedOpt}
                  disabled={config.usd == null}
                  data-testid="tier-board-config-option"
                  className="lpl-pk-ghost"
                  onClick={(e) => {
                    // 选项是行的 React 子节点：阻止冒泡避免触发行级全选/清空；不关闭弹层便于连续多选规格
                    e.stopPropagation();
                    onToggleConfig(config);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: 7, height: 27, padding: '0 7px', border: 'none', borderRadius: radius.control, background: checkedOpt ? '#e8f1ff' : 'transparent', color: config.usd == null ? color.mute : checkedOpt ? selectSoftInk : color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: config.usd == null ? 'not-allowed' : 'pointer' }}
                >
                  <span
                    aria-hidden
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 3.5,
                      border: `1px solid ${config.usd == null ? color.hairline : checkedOpt ? selectAccent : color.hairlineStrong}`,
                      background: checkedOpt ? selectAccent : color.canvas,
                      color: color.onPrimary,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      fontSize: 9,
                    }}
                  >
                    {checkedOpt ? <CheckOutlined /> : null}
                  </span>
                  <span className="tnum" style={{ ...NUM, whiteSpace: 'nowrap' }}>{configTextOf(config.sel.romram) || '标准版'}</span>
                  {isCross && (
                    <span
                      data-testid="tier-board-config-cross-tag"
                      className="tnum"
                      title={`该高配实际价格落入 ${bandShortText(config.band)} 档`}
                      style={{
                        ...NUM,
                        fontSize: 10,
                        lineHeight: '15px',
                        height: 15,
                        padding: '0 4px',
                        borderRadius: 3,
                        background: color.warningSoft,
                        color: color.warningInk,
                        fontWeight: 500,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {bandShortText(config.band)}
                    </span>
                  )}
                  <span data-testid="tier-board-config-price" className="tnum" style={{ ...NUM, marginLeft: 'auto', paddingLeft: 6, flexShrink: 0, textAlign: 'right', fontSize: 11.5, color: config.usd == null ? color.mute : checkedOpt ? selectSoftInk : color.body, whiteSpace: 'nowrap' }}>{config.usd == null ? '暂无价格' : formatPrice(Math.round(currency === 'usd' ? config.usd : config.local!), currency)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    >
      <button
        ref={btnRef}
        type="button"
        className="lpl-pk-ghost"
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`选择或更换规格：${model.name} 当前 ${selectedText}`}
        title={
          singleCrossTier
            ? `${selectedText}（实际价格落 ${bandShortText(selectedConfigs[0].band)} 档；共 ${model.configs.length} 档规格，支持多选）`
            : multiSelectedCount >= 2
              ? `已选 ${multiSelectedCount} 个规格：${selectedText}（点击继续多选或取消）`
              : `${selectedText}（共 ${model.configs.length} 档规格，支持多选）`
        }
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 2,
          minWidth: 18,
          height: 18,
          padding: multiSelectedCount >= 2 ? '0 5px' : 0,
          borderRadius: 999,
          border: `1px solid ${singleCrossTier ? 'rgba(180, 83, 9, 0.35)' : selected ? 'rgba(0, 112, 243, 0.24)' : '#e4e4e7'}`,
          background: singleCrossTier ? '#fffbeb' : color.canvas,
          color: singleCrossTier ? color.warningInk : selected ? '#4f7fc7' : color.mute,
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        {multiSelectedCount >= 2 && (
          <span data-testid="tier-board-config-multi-count" className="tnum" style={{ ...NUM, fontSize: 10, fontWeight: 600, lineHeight: '12px' }}>
            {multiSelectedCount}
          </span>
        )}
        <DownOutlined aria-hidden style={{ fontSize: 9 }} />
      </button>
    </Popover>
  );
}

/** 主关注品列的品牌切换（点品牌名 → 列出全部品牌；仅主列支持切换） */
function BrandSwitch({ brand, brands, onChoose, label }: { brand: string; brands: string[]; onChoose: (brand: string) => void; label?: string }): ReactNode {
  const [open, setOpen] = useState(false);
  useTopEscClose(open, () => setOpen(false));
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="bottomLeft"
      arrow={false}
      destroyOnHidden
      zIndex={POPOVER_Z}
      getPopupContainer={(node) => node.closest<HTMLElement>('[data-lpl-picker-panel]') ?? document.body}
      styles={{ body: { padding: 4, width: 'max-content', minWidth: 112, maxWidth: 200 } }}
      content={(
        <div role="listbox" aria-label={label ?? '列品牌'} data-testid="tier-main-brand-list" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {brands.map((b) => (
            <button
              key={b}
              type="button"
              role="option"
              aria-selected={b === brand}
              className="lpl-pk-ghost"
              onClick={() => { onChoose(b); setOpen(false); }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, height: 28, padding: '0 8px', border: 'none', borderRadius: radius.control, background: b === brand ? '#e8f1ff' : 'transparent', color: b === brand ? selectSoftInk : color.ink, font: 'inherit', fontSize: 12, textAlign: 'left', cursor: 'pointer', whiteSpace: 'nowrap' }}
            >
              <BrandDot brand={b} />
              <span className="lpl-ellipsis">{brandLabelOf(b)}</span>
              {b === brand && <CheckOutlined aria-hidden style={{ fontSize: 10, marginLeft: 'auto', color: selectAccent }} />}
            </button>
          ))}
        </div>
      )}
    >
      <button type="button" className="lpl-pk-ghost" data-testid="tier-main-brand" aria-haspopup="listbox" aria-expanded={open} aria-label={`${label ?? '列品牌'}：${brandLabelOf(brand)}，点击切换`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 6px 0 4px', border: 'none', borderRadius: radius.control, background: 'transparent', color: color.ink, font: 'inherit', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
        <BrandDot brand={brand} />
        <span className="lpl-ellipsis">{brandLabelOf(brand)}</span>
        <DownOutlined aria-hidden style={{ fontSize: 8, color: color.mute }} />
      </button>
    </Popover>
  );
}

export default function TierBoardView({
  byGroup, fullTree, draft, countryCode, industry, platform, currency, colBrands, compPage, compPageSeq, query, sort, height,
  granularity = 'model',
  showPrice = true,
  matrixModelIds, matrixByModelId, matrixSelKeys, editingPublicTpl, onSwitchToCrossCountryProduct,
  onToggleComp, onToggleMany, onBringBenchmarks, onRemoveBenchmarks, onSwapConfig, onAssignBrand, onCompPageChange, onHoverPeerBrands, onClearSearch,
}: {
  byGroup: ReadonlyMap<string, GroupPriceEntry>;
  fullTree: BrandNode[];
  draft: Draft;
  countryCode: string;
  industry: Industry;
  platform?: PlatformQuery | null;
  currency: 'usd' | 'local';
  /** 每一列的品牌（第 1 列默认我司，可在栏头换品牌） */
  colBrands: readonly string[];
  /** 竞品当前页（每页 2 个品牌）；工具行翻页器写入，横向滚动时由看板回写 */
  compPage: number;
  /** 翻页按钮或栏头换品牌触发的显式翻页序号（只在点击时 scrollTo，避免手滑反打） */
  compPageSeq?: number;
  /** 2026-12-14 方案 2A：按型号（默认清爽）| 按配置（精准跨档落位） */
  granularity?: TierGranularity;
  /** 工具行「显示价格」开关（按配置默认关闭以释放型号+配置横向空间） */
  showPrice?: boolean;
  /** 当前草稿已选产品在对标矩阵里的竞品型号 ID（标「对标」） */
  matrixModelIds?: ReadonlySet<string>;
  /** 当前草稿对标矩阵的型号 → 精确配置映射 */
  matrixByModelId?: ReadonlyMap<string, ProductSelection>;
  /** 当前草稿对标矩阵的全部「型号 × 配置」selKey 集合 */
  matrixSelKeys?: ReadonlySet<string>;
  /** 是否正处于公共模板跨国编辑态（为本国无数据机型提供一键切「按产品（含他国）」引导） */
  editingPublicTpl?: boolean;
  /** 保留当前搜索词并切换到「按产品（含他国）」 */
  onSwitchToCrossCountryProduct?: () => void;
  query: string;
  sort: 'price' | 'name';
  /** 内容区高 H（含品牌栏头 32） */
  height: number;
  onToggleComp: (sel: ProductSelection) => void;
  /** 批量勾选/取消（全部 / 档位横行 / 品牌纵列 / 品牌×档位单元格） */
  onToggleMany?: (sels: ProductSelection[], add: boolean) => void;
  /** 单个产品一键带入其对标矩阵竞品（同时确保该产品本身已勾选） */
  onBringBenchmarks?: (sourceSel: ProductSelection, benchSels: ProductSelection[]) => void;
  /** 单个产品一键取消其对标矩阵竞品（保留源产品本身） */
  onRemoveBenchmarks?: (sourceSel: ProductSelection, benchSels: ProductSelection[]) => void;
  onSwapConfig: (from: ProductSelection, to: ProductSelection) => void;
  /** 切换首列品牌（非华为品牌时华为自动置于后续第 1 列） */
  onAssignBrand: (colIndex: number, brand: string) => void;
  onCompPageChange?: (page: number) => void;
  /** 悬停某产品行时，回调其跨品牌对标竞品/主品所在品牌集合（用于翻页器轻亮离屏提示圆点） */
  onHoverPeerBrands?: (brands: ReadonlySet<string> | null) => void;
  onClearSearch: () => void;
}) {
  const isConfigMode = granularity === 'config';
  const configVersion = useConfigVersion();
  const models = useMemo(() => boardModelsOf(byGroup, countryCode, industry), [byGroup, countryCode, industry, configVersion]);
  const modelNodeById = useMemo(() => {
    const map = new Map<string, ModelNode>();
    for (const b of fullTree) for (const s of b.series) for (const m of s.models) map.set(m.modelId, m);
    return map;
  }, [fullTree]);
  const draftAllSels = useMemo(
    () => [draft.main, ...draft.comps].filter((s): s is ProductSelection => s != null),
    [draft.main, draft.comps],
  );
  const draftKeys = useMemo(() => new Set(draftAllSels.map(selKey)), [draftAllSels]);
  const primarySelForRow = (row: BoardRow): ProductSelection => {
    const mNode = modelNodeById.get(row.model.modelId);
    if (mNode) {
      const prim = primaryRomramOf(mNode, countryCode, industry);
      if (prim) {
        const hit = row.model.configs.find((c) => c.sel.romram === prim.romram && c.usd != null);
        if (hit) return hit.sel;
      }
    }
    return row.shown.sel;
  };
  const toggleRowsBatch = (rows: readonly BoardRow[]): void => {
    if (!onToggleMany || !rows.length) return;
    setOpenConfigModelId(null);
    const allSelected = rows.every((r) => r.selected);
    if (allSelected) {
      const targetModels = new Set(rows.map((r) => r.model.modelId));
      const toRemove = draftAllSels.filter((s) => targetModels.has(s.modelId));
      if (toRemove.length) onToggleMany(toRemove, false);
      return;
    }
    const toAdd = rows.filter((r) => !r.selected).map(primarySelForRow);
    if (toAdd.length) onToggleMany(toAdd, true);
  };
  const toggleConfigRowsBatch = (rows: readonly ConfigBoardRow[]): void => {
    if (!onToggleMany || !rows.length) return;
    setOpenConfigModelId(null);
    const selectable = rows.filter((r) => r.config.usd != null || r.selected);
    const pool = selectable.length > 0 ? selectable : rows;
    const allSelected = pool.every((r) => r.selected);
    if (allSelected) {
      const toRemove = pool.filter((r) => r.selected).map((r) => r.config.sel);
      if (toRemove.length) onToggleMany(toRemove, false);
      return;
    }
    const toAdd = pool.filter((r) => !r.selected).map((r) => r.config.sel);
    if (toAdd.length) onToggleMany(toAdd, true);
  };
  const brandOrder = useMemo(() => fullTree.map((b) => b.key), [fullTree]);
  const brandsWithModels = useMemo(() => brandOrder.filter((b) => models.some((m) => m.brand === b)), [brandOrder, models]);
  // 列品牌 = 调用方给定；没有数据的品牌剔除并保持顺序
  const colBrandsLive = colBrands.filter((b) => brandsWithModels.includes(b));
  const compBrands = colBrandsLive.slice(1);
  const allowed = useMemo(() => {
    const q = query.trim();
    if (!q) return null;
    const map = new Map<string, Set<string>>();
    for (const brand of searchProductTree(fullTree, q)) {
      for (const series of brand.series) for (const model of series.models) {
        map.set(model.modelId, new Set(model.romrams.map((row) => selKey({ modelId: row.modelId, romram: row.romram, skuIds: [] }))));
      }
    }
    return map;
  }, [fullTree, query]);
  const cols = useMemo(
    () => buildTierBoard(models, colBrandsLive, draft, industry, sort, allowed),
    [models, colBrandsLive, draft, industry, sort, allowed],
  );
  const configCols = useMemo(
    () => (isConfigMode ? buildTierBoardByConfig(models, colBrandsLive, draft, industry, sort, allowed) : []),
    [isConfigMode, models, colBrandsLive, draft, industry, sort, allowed],
  );
  const mainCol = cols[0];
  const compCols = cols.slice(1);
  const mainConfigCol = configCols[0];
  const compConfigCols = configCols.slice(1);
  const total = isConfigMode
    ? configCols.reduce((n, col) => n + col.count, 0)
    : cols.reduce((n, col) => n + col.count, 0);
  const pages = Math.max(1, Math.ceil(compBrands.length / COMP_PAGE_SIZE));
  /** 档位标签文案（档位阶梯表的 label，如 1000+ / 800~1000）——Eason 2026-12-01 深夜第四轮：档位还是要加上 */
  const bandLabel = useMemo(() => new Map(tierBandsOf(industry).map((b) => [b.code, b.label] as const)), [industry, configVersion]);
  const bandText = (band: string | null): string => (band == null ? '暂无现价' : bandLabel.get(band) ?? band);

  // ---- 几何：单个二维滚动容器 + 左侧档位轴 + sticky 首品牌列，从 scrollEl.clientWidth 量取列宽 ----
  const boardRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [colW, setColW] = useState((G.innerW - AXIS_W - 3 * G.tierGap) / G.tierCols);
  useLayoutEffect(() => {
    const el = scrollRef.current ?? boardRef.current;
    if (!el) return;
    const measure = (): void => {
      const w = el.clientWidth;
      if (w > 0) setColW(Math.max(220, (w - AXIS_W - 3 * G.tierGap) / G.tierCols));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pageWidth = COMP_PAGE_SIZE * (colW + G.tierGap);
  const pageOf = (scrollLeft: number): number => (pageWidth > 0 ? Math.min(pages - 1, Math.max(0, Math.round(scrollLeft / pageWidth))) : 0);
  const programmaticPageRef = useRef<number | null>(null);
  const lastSeqRef = useRef(compPageSeq ?? 0);
  // 仅显式点翻页器 / 换品牌时滚到目标页，绝不打断触控板手滑
  useEffect(() => {
    const seq = compPageSeq ?? 0;
    if (seq === lastSeqRef.current) return;
    lastSeqRef.current = seq;
    const track = scrollRef.current;
    if (!track) return;
    programmaticPageRef.current = compPage;
    track.scrollTo({ left: compPage * pageWidth, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [compPageSeq, compPage, pageWidth]);
  // 触控板 / 横向滚轮：栏头与列体同列物理锁定，只单向回写当前页码
  useEffect(() => {
    const track = scrollRef.current;
    if (!track) return;
    const onScroll = (): void => {
      const page = pageOf(track.scrollLeft);
      if (programmaticPageRef.current != null) {
        if (page === programmaticPageRef.current) programmaticPageRef.current = null;
        return;
      }
      if (page !== compPage) onCompPageChange?.(page);
    };
    track.addEventListener('scroll', onScroll, { passive: true });
    return () => track.removeEventListener('scroll', onScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageWidth, pages, compPage, onCompPageChange]);

  const rowH = G.rowH;
  const [hoveredModelId, setHoveredModelId] = useState<string | null>(null);
  const [openConfigModelId, setOpenConfigModelId] = useState<string | null>(null);
  useEffect(() => {
    setOpenConfigModelId(null);
  }, [countryCode, industry, granularity]);

  /** 按当前模型集一次性预计算每个配置的官方对标列表（O(1) 行查表，勾选草稿不再每行重跑 groupsFromBenchmark） */
  const benchBySelKey = useMemo(() => {
    const map = new Map<string, ProductSelection[]>();
    for (const m of models) {
      for (const cfg of m.configs) {
        const k = selKey(cfg.sel);
        if (!map.has(k)) {
          map.set(k, groupsFromBenchmark([cfg.sel], countryCode, platform));
        }
      }
    }
    return map;
  }, [models, countryCode, platform, configVersion]);

  /** 2026-12-12 悬停主品轻高亮对应竞品（仅针对悬停我司主品生效，悬停竞品不反向高亮） */
  const { peerModelsById, peerBrandsById } = useMemo(() => {
    const peerModels = new Map<string, Set<string>>();
    const peerBrands = new Map<string, Set<string>>();
    const link = (fromModel: string, toModel: string): void => {
      if (fromModel === toModel) return;
      let ms = peerModels.get(fromModel);
      if (!ms) { ms = new Set(); peerModels.set(fromModel, ms); }
      ms.add(toModel);
      let bs = peerBrands.get(fromModel);
      if (!bs) { bs = new Set(); peerBrands.set(fromModel, bs); }
      bs.add(brandOfModel(toModel));
    };
    for (const m of models) {
      if (!isHuaweiModel(m.modelId)) continue;
      for (const cfg of m.configs) {
        for (const b of benchBySelKey.get(selKey(cfg.sel)) ?? []) {
          link(m.modelId, b.modelId);
        }
      }
    }
    return { peerModelsById: peerModels, peerBrandsById: peerBrands };
  }, [models, benchBySelKey]);

  const highlightedPeerIds = hoveredModelId ? peerModelsById.get(hoveredModelId) : undefined;
  useEffect(() => {
    onHoverPeerBrands?.(hoveredModelId ? (peerBrandsById.get(hoveredModelId) ?? null) : null);
  }, [hoveredModelId, peerBrandsById, onHoverPeerBrands]);
  useEffect(() => () => { onHoverPeerBrands?.(null); }, [onHoverPeerBrands]);

  const priceText = (usd: number | null, local: number | null): string =>
    usd == null ? '暂无价格' : formatPrice(Math.round(currency === 'usd' ? usd : local!), currency);
  const multiPriceText = (cfgs: readonly BoardConfig[], fallback: BoardConfig): string => {
    if (cfgs.length < 2) return priceText(fallback.usd, fallback.local);
    const vals = cfgs
      .map((c) => (c.usd == null ? null : (currency === 'usd' ? c.usd : c.local)))
      .filter((v): v is number => v != null);
    if (!vals.length) return '暂无价格';
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    if (Math.round(lo) === Math.round(hi)) return formatPrice(Math.round(lo), currency);
    return `${formatPrice(Math.round(lo), currency)}–${formatPrice(Math.round(hi), currency)}`;
  };

  /** 多配置选中行的子胶囊区估算高度（单行 22px；≥2 配置时按列宽估算折行数确保跨列档位分界齐平且不裁切） */
  const subChipsExtraHeight = (row: BoardRow): number => {
    if (row.selectedConfigs.length < 2) return 0;
    const availW = Math.max(170, colW - 34);
    let lines = 1;
    let curW = 0;
    for (const c of row.selectedConfigs) {
      const txt = `${configTextOf(c.sel.romram) || '标准版'} ${priceText(c.usd, c.local)}`;
      const chipW = Math.min(availW, Math.max(66, txt.length * 6.4 + 26));
      if (curW > 0 && curW + 4 + chipW > availW) {
        lines += 1;
        curW = chipW;
      } else {
        curW = curW > 0 ? curW + 4 + chipW : chipW;
      }
    }
    return lines * 22 + 5;
  };

  const rowNode = (row: BoardRow, names: string[], colIndex: number) => {
    const matrixSel = matrixByModelId?.get(row.model.modelId);
    const isMatrix = matrixSel != null || !!matrixModelIds?.has(row.model.modelId);
    const displayShown = row.shown;
    const hasMultiConfigs = row.model.configs.length > 1;
    const isMultiSelected = row.selectedConfigs.length >= 2;
    /** 复选框专用：整型号全选（主力）或清空该型号全部已选配置 */
    const toggleWholeModel = (): void => {
      if (row.selected) {
        setOpenConfigModelId(null);
        if (row.selectedConfigs.length > 1 && onToggleMany) {
          onToggleMany(row.selectedConfigs.map((c) => c.sel), false);
        } else {
          onToggleComp((row.selectedConfigs[0] ?? displayShown).sel);
        }
        return;
      }
      onToggleComp(primarySelForRow(row));
      if (hasMultiConfigs) {
        setOpenConfigModelId(row.model.modelId);
      }
    };
    /** 点击行身：已选 ≥2 档时改为打开配置多选浮层（绝不误清空）；其余与复选框一致 */
    const toggleRowBody = (): void => {
      if (isMultiSelected) {
        setOpenConfigModelId((prev) => (prev === row.model.modelId ? null : row.model.modelId));
        return;
      }
      toggleWholeModel();
    };
    const matrixConfigText = matrixSel ? configTextOf(matrixSel.romram) : '';
    const rowSelected = row.selected;
    const isPeerHighlighted = Boolean(highlightedPeerIds?.has(row.model.modelId));
    /** 行内勾选框自己的按键：空格走原生切换；回车原生不切换，沿用此前的行为 = 切换这一行 */
    const boxKeys = (e: ReactKeyboardEvent): void => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      toggleWholeModel();
    };
    const specText = isMultiSelected
      ? row.selectedConfigs.map((c) => configTextOf(c.sel.romram)).filter(Boolean).join('、')
      : configTextOf(displayShown.sel.romram);
    const toggleConfig = (config: BoardConfig): void => {
      onToggleComp(config.sel);
    };
    const toggleAllConfigs = (configs: readonly BoardConfig[], selectAll: boolean): void => {
      if (!configs.length) return;
      if (onToggleMany) {
        onToggleMany(configs.map((c) => c.sel), selectAll);
        return;
      }
      for (const c of configs) onToggleComp(c.sel);
    };
    void onSwapConfig;
    const benchSources = row.selectedConfigs.length > 0 ? row.selectedConfigs.map((c) => c.sel) : [primarySelForRow(row)];
    const rowBench = (() => {
      if (!onBringBenchmarks) return [] as ProductSelection[];
      if (benchSources.length === 1) return benchBySelKey.get(selKey(benchSources[0])) ?? [];
      const seen = new Set<string>();
      const out: ProductSelection[] = [];
      for (const srcSel of benchSources) {
        for (const b of benchBySelKey.get(selKey(srcSel)) ?? []) {
          const bk = selKey(b);
          if (seen.has(bk)) continue;
          seen.add(bk);
          out.push(b);
        }
      }
      return out;
    })();
    const missingBench = rowBench.filter((b) => !draftKeys.has(selKey(b)));
    const benchNames = (items: readonly ProductSelection[]): string =>
      items.map((b) => [fullModelName(brandOfModel(b.modelId), modelNameOf(b.modelId)), configTextOf(b.romram)].filter(Boolean).join(' ')).join('、');
    const benchTip = missingBench.length > 0
      ? `点击带入竞品：${benchNames(missingBench)}`
      : rowBench.length > 0
        ? `点击取消竞品：${benchNames(rowBench)}`
        : '';
    const hasBenchSwap = Boolean(onBringBenchmarks && rowBench.length > 0);
    const rowPriceStr = multiPriceText(row.selectedConfigs, displayShown);
    return (
      <div
        key={row.model.modelId}
        data-testid="tier-row-wrap"
        style={{
          display: 'flex',
          flexDirection: 'column',
          borderRadius: G.rowRadius,
          background: isMultiSelected ? 'rgba(232, 241, 255, 0.42)' : undefined,
        }}
      >
        <div
          role="option"
          aria-selected={rowSelected}
          aria-label={`${row.model.name} ${specText} ${rowPriceStr}`}
          data-testid="tier-row"
          data-selected={rowSelected ? 'true' : undefined}
          data-bench-highlight={isPeerHighlighted ? 'true' : undefined}
          data-col={colIndex}
          tabIndex={0}
          className={hasBenchSwap ? 'lpl-picker-row has-bench-swap' : 'lpl-picker-row'}
          onMouseEnter={() => setHoveredModelId(row.model.modelId)}
          onMouseLeave={() => setHoveredModelId((prev) => (prev === row.model.modelId ? null : prev))}
          onFocus={() => setHoveredModelId(row.model.modelId)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setHoveredModelId((prev) => (prev === row.model.modelId ? null : prev));
            }
          }}
          onClick={toggleRowBody}
          onKeyDown={(e) => {
            // 只处理行自己的按键：行内嵌套的勾选框 / 配置 chip 各自响应自己的（焦点在 chip 上按回车是
            // 打开浮层，不是取消勾选——2026-12-04 审计修复 D-38）
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRowBody(); }
          }}
          style={{
            height: rowH, display: 'flex', alignItems: 'center', gap: 5,
            padding: `0 ${G.rowPadX}px`, borderRadius: G.rowRadius,
            boxSizing: 'border-box', outline: 'none',
          }}
        >
          <Checkbox checked={row.selected} aria-label={`选择 ${row.model.name}`} onClick={(e) => e.stopPropagation()} onKeyDown={boxKeys} onChange={toggleWholeModel} style={{ flexShrink: 0, marginRight: 0 }} />
          <Tooltip title={`${row.model.name}${specText ? ` ${specText}` : ''}${isMatrix && matrixConfigText ? ` · 竞品 ${matrixConfigText}` : ''}`} zIndex={POPOVER_Z} mouseEnterDelay={0.5}>
            <span data-testid="tier-row-name" data-full-name={row.model.name} className="lpl-ellipsis" style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, fontWeight: rowSelected ? 500 : 400, color: color.ink }}>{displayNameOf(row.model.name, names)}</span>
          </Tooltip>
          {hasMultiConfigs && (
            <ConfigChip
              model={row.model}
              shown={displayShown}
              selectedConfigs={row.selectedConfigs}
              currency={currency}
              selected={rowSelected}
              testId={rowSelected ? 'tier-board-config-chip' : 'tier-board-config-trigger'}
              bandLabelMap={bandLabel}
              matrixSelKeys={matrixSelKeys}
              open={openConfigModelId === row.model.modelId}
              onOpenChange={(next) => setOpenConfigModelId(next ? row.model.modelId : (prev) => (prev === row.model.modelId ? null : prev))}
              onToggleConfig={toggleConfig}
              onToggleAllConfigs={toggleAllConfigs}
            />
          )}
          {(showPrice || hasBenchSwap) && (
            <span className="lpl-tier-tail" style={{ minWidth: showPrice ? G.tierPriceMinW : 0 }}>
              {showPrice && (
                <span className="lpl-tier-tail-price">
                  <span className="tnum" data-testid="tier-row-price" style={{ ...NUM, minWidth: G.tierPriceMinW, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: rowSelected ? color.ink : color.mute, whiteSpace: 'nowrap' }}>
                    {rowPriceStr}
                  </span>
                </span>
              )}
              {hasBenchSwap && (
                <span className="lpl-tier-tail-bench">
                  {missingBench.length > 0 ? (
                    <Tooltip title={benchTip} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
                      <button
                        type="button"
                        data-testid="tier-row-bring-bench"
                        aria-pressed={false}
                        aria-label={`为 ${row.model.name} 带入 ${missingBench.length} 款竞品`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onBringBenchmarks?.(benchSources[0], missingBench);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          height: 18,
                          padding: '0 6px',
                          borderRadius: radius.control,
                          border: `1px solid ${color.hairline}`,
                          background: color.canvas,
                          color: color.body,
                          font: 'inherit',
                          fontSize: 10,
                          fontWeight: 500,
                          lineHeight: '14px',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        竞品
                      </button>
                    </Tooltip>
                  ) : (
                    <Tooltip title={benchTip} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
                      <button
                        type="button"
                        data-testid="tier-row-bench-done"
                        aria-pressed={true}
                        aria-label={`取消 ${row.model.name} 的 ${rowBench.length} 款竞品`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveBenchmarks?.(benchSources[0], rowBench);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          height: 18,
                          padding: '0 6px',
                          borderRadius: radius.control,
                          border: `1px solid ${selectAccent}`,
                          background: selectSoft,
                          color: selectSoftInk,
                          font: 'inherit',
                          fontSize: 10,
                          fontWeight: 600,
                          lineHeight: '14px',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        竞品
                      </button>
                    </Tooltip>
                  )}
                </span>
              )}
            </span>
          )}
        </div>
        {isMultiSelected && (
          <div
            data-testid="tier-row-subchips"
            onClick={(e) => e.stopPropagation()}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 3,
              padding: `0 ${G.rowPadX}px 4px ${G.rowPadX + 21}px`,
            }}
          >
            {row.selectedConfigs.map((cfg) => {
              const cfgLabel = configTextOf(cfg.sel.romram) || '标准版';
              return (
                <span
                  key={cfg.selKey}
                  data-testid="tier-row-subchip"
                  className="tnum"
                  style={{
                    ...NUM,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    height: 18,
                    padding: '0 3px 0 5px',
                    borderRadius: 4,
                    background: color.canvas,
                    border: '1px solid rgba(0, 112, 243, 0.24)',
                    fontSize: 10,
                    color: selectSoftInk,
                    fontWeight: 500,
                    whiteSpace: 'nowrap',
                    maxWidth: '100%',
                  }}
                >
                  <span className="lpl-ellipsis">{cfgLabel}</span>
                  {showPrice && <span style={{ color: color.mute, fontWeight: 400 }}>{priceText(cfg.usd, cfg.local)}</span>}
                  <button
                    type="button"
                    aria-label={`取消配置 ${row.model.name} ${cfgLabel}`}
                    className="lpl-pk-pill-x"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleConfig(cfg);
                    }}
                    style={{
                      width: 13,
                      height: 13,
                      border: 'none',
                      borderRadius: 3,
                      background: 'transparent',
                      color: color.mute,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      padding: 0,
                      flexShrink: 0,
                    }}
                  >
                    <CloseOutlined aria-hidden style={{ fontSize: 8 }} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  /** 按配置展开行（方案 2A「按配置」模式：每条 型号×配置 独立成行并落入自身真实档位） */
  const configRowNode = (row: ConfigBoardRow, names: string[], colIndex: number) => {
    const cfg = row.config;
    const specLabel = configTextOf(cfg.sel.romram) || '标准版';
    const rowSelected = row.selected;
    const isPeerHighlighted = Boolean(highlightedPeerIds?.has(row.model.modelId));
    const isCross = cfg.usd != null && cfg.band != null && cfg.band !== row.model.startBand;
    const disabled = cfg.usd == null && !rowSelected;
    const toggle = (): void => {
      if (disabled) return;
      onToggleComp(cfg.sel);
    };
    const boxKeys = (e: ReactKeyboardEvent): void => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      toggle();
    };
    const rowBench = onBringBenchmarks ? (benchBySelKey.get(cfg.selKey) ?? []) : [];
    const missingBench = rowBench.filter((b) => !draftKeys.has(selKey(b)));
    const benchNames = (items: readonly ProductSelection[]): string =>
      items.map((b) => [fullModelName(brandOfModel(b.modelId), modelNameOf(b.modelId)), configTextOf(b.romram)].filter(Boolean).join(' ')).join('、');
    const benchTip = missingBench.length > 0
      ? `点击带入竞品：${benchNames(missingBench)}`
      : rowBench.length > 0
        ? `点击取消竞品：${benchNames(rowBench)}`
        : '';
    const hasBenchSwap = Boolean(onBringBenchmarks && rowBench.length > 0);
    return (
      <div
        key={cfg.selKey}
        role="option"
        aria-selected={rowSelected}
        aria-label={`${row.model.name} ${specLabel} ${priceText(cfg.usd, cfg.local)}`}
        data-testid="tier-row"
        data-granularity="config"
        data-selected={rowSelected ? 'true' : undefined}
        data-bench-highlight={isPeerHighlighted ? 'true' : undefined}
        data-col={colIndex}
        tabIndex={0}
        className={hasBenchSwap ? 'lpl-picker-row has-bench-swap' : 'lpl-picker-row'}
        onMouseEnter={() => setHoveredModelId(row.model.modelId)}
        onMouseLeave={() => setHoveredModelId((prev) => (prev === row.model.modelId ? null : prev))}
        onFocus={() => setHoveredModelId(row.model.modelId)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setHoveredModelId((prev) => (prev === row.model.modelId ? null : prev));
          }
        }}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        }}
        style={{
          height: rowH,
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          padding: `0 ${G.rowPadX}px`,
          borderRadius: G.rowRadius,
          boxSizing: 'border-box',
          outline: 'none',
          opacity: disabled ? 0.55 : 1,
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      >
        <Checkbox checked={rowSelected} disabled={disabled} aria-label={`选择 ${row.model.name} ${specLabel}`} onClick={(e) => e.stopPropagation()} onKeyDown={boxKeys} onChange={toggle} style={{ flexShrink: 0, marginRight: 0 }} />
        <Tooltip title={`${row.model.name} ${specLabel}${isCross ? `（高配落入 ${bandText(cfg.band)} 档）` : ''}`} zIndex={POPOVER_Z} mouseEnterDelay={0.5}>
          <span data-testid="tier-row-name" data-full-name={row.model.name} className="lpl-ellipsis" style={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, fontWeight: rowSelected ? 500 : 400, color: color.ink }}>
            {displayNameOf(row.model.name, names)}
          </span>
        </Tooltip>
        <span
          data-testid="tier-config-row-spec"
          className="tnum lpl-ellipsis"
          title={specLabel}
          style={{
            ...NUM,
            fontSize: 10.5,
            height: 17,
            lineHeight: '17px',
            padding: '0 5px',
            borderRadius: 4,
            background: rowSelected ? color.canvas : color.canvasSoft2,
            color: rowSelected ? selectSoftInk : color.mute,
            maxWidth: showPrice ? 96 : 152,
            flexShrink: 0,
            whiteSpace: 'nowrap',
          }}
        >
          {specLabel}
        </span>
        {(showPrice || hasBenchSwap) && (
          <span className="lpl-tier-tail" style={{ minWidth: showPrice ? G.tierPriceMinW : 0 }}>
            {showPrice && (
              <span className="lpl-tier-tail-price">
                <span className="tnum" data-testid="tier-row-price" style={{ ...NUM, minWidth: G.tierPriceMinW, flexShrink: 0, textAlign: 'right', fontSize: G.priceFont, color: rowSelected ? color.ink : color.mute, whiteSpace: 'nowrap' }}>
                  {priceText(cfg.usd, cfg.local)}
                </span>
              </span>
            )}
            {hasBenchSwap && (
              <span className="lpl-tier-tail-bench">
                {missingBench.length > 0 ? (
                  <Tooltip title={benchTip} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
                    <button
                      type="button"
                      data-testid="tier-row-bring-bench"
                      aria-pressed={false}
                      aria-label={`为 ${row.model.name} 带入 ${missingBench.length} 款竞品`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onBringBenchmarks?.(cfg.sel, missingBench);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        height: 18,
                        padding: '0 6px',
                        borderRadius: radius.control,
                        border: `1px solid ${color.hairline}`,
                        background: color.canvas,
                        color: color.body,
                        font: 'inherit',
                        fontSize: 10,
                        fontWeight: 500,
                        lineHeight: '14px',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      竞品
                    </button>
                  </Tooltip>
                ) : (
                  <Tooltip title={benchTip} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
                    <button
                      type="button"
                      data-testid="tier-row-bench-done"
                      aria-pressed={true}
                      aria-label={`取消 ${row.model.name} 的 ${rowBench.length} 款竞品`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveBenchmarks?.(cfg.sel, rowBench);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        height: 18,
                        padding: '0 6px',
                        borderRadius: radius.control,
                        border: `1px solid ${selectAccent}`,
                        background: selectSoft,
                        color: selectSoftInk,
                        font: 'inherit',
                        fontSize: 10,
                        fontWeight: 600,
                        lineHeight: '14px',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      竞品
                    </button>
                  </Tooltip>
                )}
              </span>
            )}
          </span>
        )}
      </div>
    );
  };

  // 栏头 / 列体各画三边（栏头不画底边、列体不画顶边）→ 两者相接处没有缝
  const HEAD_EDGE = 'inset 0 1px 0 #ebebeb, inset 1px 0 0 #ebebeb, inset -1px 0 0 #ebebeb';
  const BODY_EDGE = 'inset 0 -1px 0 #ebebeb, inset 1px 0 0 #ebebeb, inset -1px 0 0 #ebebeb';
  // 二维矩阵行高跨列对齐：最左固定档位轴 + 全部品牌列共用同一 bandList 与 bandSectionH
  const bandList = isConfigMode ? bandsOf(configCols, industry) : bandsOf(cols, industry);
  const BAND_LABEL_H = 26;
  const ROW_GAP = 2;
  const maxBodyHeightByBand = new Map<string, number>();
  if (isConfigMode) {
    for (const col of configCols) {
      for (const sec of col.sections) {
        const n = sec.rows.length;
        const bodyH = n > 0 ? n * rowH + (n - 1) * ROW_GAP : 0;
        maxBodyHeightByBand.set(sec.band ?? '', Math.max(maxBodyHeightByBand.get(sec.band ?? '') ?? 0, bodyH));
      }
    }
  } else {
    for (const col of cols) {
      for (const sec of col.sections) {
        const n = sec.rows.length;
        const bodyH = n > 0
          ? sec.rows.reduce((sum, r) => sum + rowH + subChipsExtraHeight(r), 0) + (n - 1) * ROW_GAP
          : 0;
        maxBodyHeightByBand.set(sec.band ?? '', Math.max(maxBodyHeightByBand.get(sec.band ?? '') ?? 0, bodyH));
      }
    }
  }
  const bandSectionH = (band: string, si: number): number =>
    (si > 0 ? 4 : 1) + BAND_LABEL_H + (maxBodyHeightByBand.get(band) ?? 0);

  const allVisibleModelRows = cols.flatMap((c) => c.sections.flatMap((s) => s.rows));
  const allVisibleConfigRows = configCols.flatMap((c) => c.sections.flatMap((s) => s.rows));
  const allTotalCnt = isConfigMode ? allVisibleConfigRows.length : allVisibleModelRows.length;
  const allSelCnt = isConfigMode
    ? allVisibleConfigRows.filter((r) => r.selected).length
    : allVisibleModelRows.filter((r) => r.selected).length;
  const allChecked = allTotalCnt > 0 && allSelCnt === allTotalCnt;
  const allPartial = allSelCnt > 0 && allSelCnt < allTotalCnt;
  const bandModelRowsMap = new Map<string, BoardRow[]>();
  const bandConfigRowsMap = new Map<string, ConfigBoardRow[]>();
  for (const band of bandList) {
    if (isConfigMode) {
      bandConfigRowsMap.set(band, configCols.flatMap((c) => c.sections.find((s) => (s.band ?? '') === band)?.rows ?? []));
    } else {
      bandModelRowsMap.set(band, cols.flatMap((c) => c.sections.find((s) => (s.band ?? '') === band)?.rows ?? []));
    }
  }
  const headCell = (col: BoardCol | ConfigBoardCol, i: number, flex?: string) => {
    const colModelRows = !isConfigMode ? (col as BoardCol).sections.flatMap((s) => s.rows) : [];
    const colCfgRows = isConfigMode ? (col as ConfigBoardCol).sections.flatMap((s) => s.rows) : [];
    const colTotal = isConfigMode ? colCfgRows.length : colModelRows.length;
    const colSelCnt = isConfigMode
      ? colCfgRows.filter((r) => r.selected).length
      : colModelRows.filter((r) => r.selected).length;
    const colAll = colTotal > 0 && colSelCnt === colTotal;
    const colPartial = colSelCnt > 0 && colSelCnt < colTotal;
    return (
      <div
        key={`${i}-${col.brand}`}
        data-testid="tier-col-head"
        style={{
          flex: flex ?? `0 0 ${colW}px`,
          height: G.brandHeadH,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: `0 ${G.rowPadX}px`,
          borderRadius: `${G.cardRadius}px ${G.cardRadius}px 0 0`,
          background: col.main ? color.canvasSoft : color.canvas,
          boxShadow: HEAD_EDGE,
          borderBottom: 'none',
          boxSizing: 'border-box',
        }}
      >
        {onToggleMany && colTotal > 0 && (
          <Tooltip
            title={
              isConfigMode
                ? `全选 / 取消「${brandLabelOf(col.brand)}」全部 ${colTotal} 个配置`
                : `全选 / 取消「${brandLabelOf(col.brand)}」全部 ${colTotal} 款（每型号选 1 主力配置）`
            }
            zIndex={POPOVER_Z}
            mouseEnterDelay={0.4}
          >
            <Checkbox
              data-testid="tier-col-select-all"
              data-brand={col.brand}
              aria-label={`全选品牌 ${brandLabelOf(col.brand)}`}
              checked={colAll}
              indeterminate={colPartial}
              onClick={(e) => e.stopPropagation()}
              onChange={() => (isConfigMode ? toggleConfigRowsBatch(colCfgRows) : toggleRowsBatch(colModelRows))}
              style={{ flexShrink: 0, marginRight: 0 }}
            />
          </Tooltip>
        )}
        {col.main ? (
          <BrandSwitch brand={col.brand} brands={brandsWithModels} onChoose={(b) => onAssignBrand(0, b)} label="列品牌" />
        ) : (
          <span
            data-testid="tier-comp-brand"
            title={brandLabelOf(col.brand)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 4px', color: color.ink, fontSize: 12, fontWeight: 600, minWidth: 0 }}
          >
            <BrandDot brand={col.brand} />
            <span className="lpl-ellipsis">{brandLabelOf(col.brand)}</span>
          </span>
        )}
        {colSelCnt > 0 && (
          <span className="tnum" data-testid="tier-col-status" style={{ marginLeft: 'auto', fontSize: 11, color: selectSoftInk, whiteSpace: 'nowrap' }}>
            {colSelCnt}/{colTotal}
          </span>
        )}
      </div>
    );
  };
  const colBody = (col: BoardCol | ConfigBoardCol, i: number, flex?: string) => {
    const names = isConfigMode
      ? [...new Set((col as ConfigBoardCol).sections.flatMap((s) => s.rows.map((r) => r.model.name)))]
      : (cols[i]?.sections.flatMap((s) => s.rows.map((r) => r.model.name)) ?? []);
    const unit = isConfigMode ? '项' : '款';
    return (
      <div
        key={col.brand}
        data-testid="tier-col"
        data-col={i}
        style={{
          flex: flex ?? `0 0 ${colW}px`,
          boxSizing: 'border-box',
          borderRadius: `0 0 ${G.cardRadius}px ${G.cardRadius}px`,
          background: col.main ? color.canvasSoft : color.canvas,
          boxShadow: BODY_EDGE,
          padding: 4,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {col.count === 0 && <div style={{ height: rowH, display: 'flex', alignItems: 'center', padding: `0 ${G.rowPadX}px`, fontSize: 11, color: color.mute }}>该品牌没有匹配的型号</div>}
        {bandList.map((band, si) => {
          const modelRows = !isConfigMode ? ((col as BoardCol).sections.find((sec) => (sec.band ?? '') === band)?.rows ?? []) : [];
          const cfgRows = isConfigMode ? ((col as ConfigBoardCol).sections.find((sec) => (sec.band ?? '') === band)?.rows ?? []) : [];
          const cellTotal = isConfigMode ? cfgRows.length : modelRows.length;
          const cellSelCnt = isConfigMode
            ? cfgRows.filter((r) => r.selected).length
            : modelRows.filter((r) => r.selected).length;
          const cellAll = cellTotal > 0 && cellSelCnt === cellTotal;
          const cellPartial = cellSelCnt > 0 && cellSelCnt < cellTotal;
          return (
            <div key={band || 'none'} data-testid="tier-section" data-band={band} style={{ display: 'flex', flexDirection: 'column', height: bandSectionH(band, si), flexShrink: 0 }}>
              {/* 品牌 × 档位单元格顶带：与本列产品复选框左对齐，单点全选/取消本品牌本档位；无产品空档留白保齐 */}
              <div data-testid="tier-band" style={{ height: BAND_LABEL_H, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 5, marginTop: si > 0 ? 4 : 1, borderTop: si > 0 ? `1px solid ${color.hairline}` : undefined, padding: `0 ${G.rowPadX}px`, fontSize: 11, lineHeight: '16px', color: color.mute, whiteSpace: 'nowrap' }}>
                {cellTotal > 0 && onToggleMany ? (
                  <Tooltip title={`全选 / 取消「${brandLabelOf(col.brand)} · ${bandText(band || null)}」${cellTotal} ${unit}`} zIndex={POPOVER_Z} mouseEnterDelay={0.4}>
                    <label
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', minWidth: 0 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        data-testid="tier-cell-select-all"
                        data-brand={col.brand}
                        data-band={band}
                        aria-label={`全选 ${brandLabelOf(col.brand)} ${bandText(band || null)}`}
                        checked={cellAll}
                        indeterminate={cellPartial}
                        onChange={() => (isConfigMode ? toggleConfigRowsBatch(cfgRows) : toggleRowsBatch(modelRows))}
                        style={{ flexShrink: 0, marginRight: 0 }}
                      />
                      <span className="tnum" style={{ ...NUM, fontSize: 11, fontWeight: cellSelCnt > 0 ? 600 : 400, color: cellSelCnt > 0 ? selectSoftInk : color.mute }}>
                        {cellSelCnt > 0 ? `${cellSelCnt}/${cellTotal}${unit}` : `${cellTotal}${unit}`}
                      </span>
                    </label>
                  </Tooltip>
                ) : cellTotal > 0 ? (
                  <span className="tnum" style={{ ...NUM, fontSize: 11, color: color.mute }}>{cellTotal}{unit}</span>
                ) : null}
              </div>
              {cellTotal > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: ROW_GAP }}>
                  {isConfigMode
                    ? cfgRows.map((row) => configRowNode(row, names, i))
                    : modelRows.map((row) => rowNode(row, names, i))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };
  const axisCol = (
    <div
      data-testid="tier-axis-col"
      style={{
        position: 'sticky',
        left: 0,
        zIndex: 4,
        flex: '0 0 auto',
        width: AXIS_W + G.tierGap,
        paddingRight: G.tierGap,
        boxSizing: 'border-box',
        background: color.canvas,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        data-testid="tier-axis-head"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 6,
          height: G.brandHeadH,
          display: 'flex',
          alignItems: 'center',
          padding: '0 6px',
          borderRadius: `${G.cardRadius}px ${G.cardRadius}px 0 0`,
          background: color.canvasSoft,
          boxShadow: HEAD_EDGE,
          boxSizing: 'border-box',
        }}
      >
        {onToggleMany && allTotalCnt > 0 ? (
          <Tooltip
            title={
              isConfigMode
                ? `全选 / 取消当前全部 ${allTotalCnt} 个配置`
                : `全选 / 取消当前全部 ${allTotalCnt} 款（每型号选 1 主力配置）`
            }
            zIndex={POPOVER_Z}
            mouseEnterDelay={0.35}
          >
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', minWidth: 0 }}>
              <Checkbox
                data-testid="tier-select-all"
                aria-label="全选全部品牌与档位"
                checked={allChecked}
                indeterminate={allPartial}
                onChange={() => (isConfigMode ? toggleConfigRowsBatch(allVisibleConfigRows) : toggleRowsBatch(allVisibleModelRows))}
                style={{ flexShrink: 0, marginRight: 0 }}
              />
              <span style={{ fontSize: 12, fontWeight: 600, color: allSelCnt > 0 ? selectSoftInk : color.ink, whiteSpace: 'nowrap' }}>全部</span>
            </label>
          </Tooltip>
        ) : (
          <span style={{ fontSize: 12, fontWeight: 600, color: color.mute }}>档位</span>
        )}
      </div>
      <div
        style={{
          flex: '1 1 auto',
          boxSizing: 'border-box',
          borderRadius: `0 0 ${G.cardRadius}px ${G.cardRadius}px`,
          background: color.canvasSoft,
          boxShadow: BODY_EDGE,
          padding: 4,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {bandList.map((band, si) => {
          const bandModels = !isConfigMode ? (bandModelRowsMap.get(band) ?? []) : [];
          const bandCfgs = isConfigMode ? (bandConfigRowsMap.get(band) ?? []) : [];
          const bandTotal = isConfigMode ? bandCfgs.length : bandModels.length;
          const bandSelCnt = isConfigMode
            ? bandCfgs.filter((r) => r.selected).length
            : bandModels.filter((r) => r.selected).length;
          const bandAll = bandTotal > 0 && bandSelCnt === bandTotal;
          const bandPartial = bandSelCnt > 0 && bandSelCnt < bandTotal;
          const label = bandText(band || null);
          const [line1, line2] = axisBandLines(label);
          return (
            <div
              key={band || 'none'}
              data-testid="tier-axis-band"
              data-band={band}
              style={{ display: 'flex', flexDirection: 'column', height: bandSectionH(band, si), flexShrink: 0 }}
            >
              <div
                style={{
                  minHeight: BAND_LABEL_H,
                  boxSizing: 'border-box',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 3,
                  marginTop: si > 0 ? 4 : 1,
                  borderTop: si > 0 ? `1px solid ${color.hairline}` : undefined,
                  padding: '2px 1px 0',
                }}
              >
                {onToggleMany && bandTotal > 0 ? (
                  <Tooltip title={`横向全选 / 取消全部品牌「${label}」共 ${bandTotal} ${isConfigMode ? '项配置' : '款'}`} zIndex={POPOVER_Z} mouseEnterDelay={0.35}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, cursor: 'pointer', minWidth: 0 }}>
                      <Checkbox
                        data-testid="tier-band-select-all"
                        data-band={band}
                        aria-label={`全选档位 ${label}`}
                        checked={bandAll}
                        indeterminate={bandPartial}
                        onChange={() => (isConfigMode ? toggleConfigRowsBatch(bandCfgs) : toggleRowsBatch(bandModels))}
                        style={{ flexShrink: 0, marginRight: 0 }}
                      />
                      <span
                        className="tnum"
                        style={{
                          ...NUM,
                          display: 'inline-flex',
                          flexDirection: 'column',
                          fontSize: 10,
                          lineHeight: '11px',
                          fontWeight: bandAll || bandPartial ? 600 : 500,
                          color: bandAll || bandPartial ? selectSoftInk : color.body,
                        }}
                      >
                        <span>{line1}</span>
                        {line2 && <span>{line2}</span>}
                      </span>
                    </label>
                  </Tooltip>
                ) : (
                  <span className="tnum" style={{ ...NUM, display: 'inline-flex', flexDirection: 'column', fontSize: 10, lineHeight: '11px', color: color.body }}>
                    <span>{line1}</span>
                    {line2 && <span>{line2}</span>}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
  const emptyCol = total === 0;
  const crossCountrySwitchBtn = editingPublicTpl && onSwitchToCrossCountryProduct ? (
    <button
      type="button"
      data-testid="tier-cross-country-switch-hint"
      onClick={onSwitchToCrossCountryProduct}
      className="lpl-pk-ghost"
      style={{
        height: 26,
        padding: '0 10px',
        border: `1px solid ${selectAccent}`,
        borderRadius: radius.control,
        background: selectSoft,
        color: selectSoftInk,
        font: 'inherit',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      当前国家无此机型？切到「按产品（含他国）」查找 →
    </button>
  ) : null;
  const emptyNode = (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, color: color.mute, fontSize: 12 }}>
      <span>没有匹配的型号</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
        {crossCountrySwitchBtn}
        <button type="button" className="lpl-pk-ghost" onClick={onClearSearch} style={{ height: 26, padding: '0 10px', border: `1px solid ${color.hairline}`, borderRadius: radius.control, background: color.canvas, color: color.body, font: 'inherit', fontSize: 12, cursor: 'pointer' }}>清除搜索</button>
      </div>
    </div>
  );
  const activeMainCol = isConfigMode ? mainConfigCol : mainCol;
  const activeCompCols = isConfigMode ? compConfigCols : compCols;
  return (
    <div
      ref={boardRef}
      data-testid="tier-board"
      data-granularity={granularity}
      className="lpl-tier-board-wrap"
      style={{ height, minWidth: 0, display: 'flex', flexDirection: 'column' }}
      role="listbox"
      aria-label="按档位选品"
    >
      <div className="lpl-vbar-row" style={{ flex: '1 1 0', minHeight: 0, minWidth: 0 }}>
        <div
          ref={scrollRef}
          className="lpl-tier-scroll lpl-tier-scroll-h lpl-picker-list"
          style={{ flex: '1 1 0', height: '100%', overflowX: 'auto', overflowY: 'auto', position: 'relative', minWidth: 0 }}
        >
          {emptyCol ? emptyNode : (
            <div style={{ display: 'flex', alignItems: 'stretch', width: 'max-content', minWidth: '100%' }}>
              {axisCol}
              {activeMainCol && (
                <div
                  style={{
                    position: 'sticky',
                    left: AXIS_W + G.tierGap,
                    zIndex: 3,
                    flex: '0 0 auto',
                    width: colW + G.tierGap,
                    paddingRight: G.tierGap,
                    boxSizing: 'border-box',
                    background: color.canvas,
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <div style={{ position: 'sticky', top: 0, zIndex: 2, background: color.canvas }}>
                    {headCell(activeMainCol, 0, 'none')}
                  </div>
                  {colBody(activeMainCol, 0, '1 1 auto')}
                </div>
              )}
              <div
                data-testid="tier-comp-track"
                style={{ position: 'relative', zIndex: 1, display: 'flex', gap: G.tierGap, alignItems: 'stretch' }}
              >
                {activeCompCols.map((col, i) => (
                  <div
                    key={col.brand}
                    style={{ flex: `0 0 ${colW}px`, display: 'flex', flexDirection: 'column', minWidth: 0 }}
                  >
                    <div style={{ position: 'sticky', top: 0, zIndex: 2, background: color.canvas }}>
                      {headCell(col, i + 1, 'none')}
                    </div>
                    {colBody(col, i + 1, '1 1 auto')}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <PickerListScrollBar listRef={scrollRef} ariaLabel="按档位列表纵向滑动块" />
      </div>
      <SplitScrollBar
        trackRef={scrollRef}
        ariaLabel="按档位列表横向滑动块"
        title="拖动滑块、点击轨道或使用左右方向键查看更多品牌列"
      />
      {!emptyCol && editingPublicTpl && onSwitchToCrossCountryProduct && (
        <div
          style={{
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            paddingTop: 4,
          }}
        >
          <button
            type="button"
            data-testid="tier-cross-country-switch-hint"
            onClick={onSwitchToCrossCountryProduct}
            className="lpl-pk-ghost"
            style={{
              height: 22,
              padding: '0 8px',
              border: 'none',
              borderRadius: radius.control,
              background: 'transparent',
              color: selectSoftInk,
              font: 'inherit',
              fontSize: 11.5,
              fontWeight: 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            当前国家无此机型？切到「按产品（含他国）」查找 →
          </button>
        </div>
      )}
    </div>
  );
}
